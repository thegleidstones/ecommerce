import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { EmailProblema } from '@ecommerce/contratos';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { LimitesService, MuitasTentativasException } from '../../infra/auth/limites.service.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { emailsPedido, webhooksRecebidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { ipDesconhecido, redeDoIp } from '../vitrine/rede-ip.js';
import { assinaturaSvixValida, type CabecalhosSvix } from './assinatura-svix.js';

const PROVEDOR = 'resend';

/** Assinaturas inválidas por IP na janela dos limites (15 min). */
const MAX_FALHAS_POR_IP = 30;

/** Só o que escolhe a linha: o corpo traz o destinatário e o assunto, que não são lidos. */
const dadosSchema = z.object({
  email_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  tags: z.object({ loja: z.uuid(), email: z.uuid() }),
});
const avisoSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('email.bounced'),
    data: dadosSchema.extend({
      bounce: z.object({ type: z.string(), subType: z.string().optional() }),
    }),
  }),
  z.object({ type: z.literal('email.complained'), data: dadosSchema }),
  z.object({ type: z.literal('email.suppressed'), data: dadosSchema }),
]);
type AvisoResend = z.infer<typeof avisoSchema>;

/** Devoluções passageiras (caixa cheia, servidor fora): o Resend ainda tenta entregar. */
const PASSAGEIRAS = ['Transient', 'Temporary'];
/** O endereço já estava na lista de bloqueio: não é uma devolução deste e-mail. */
const SUPRIMIDAS = ['Suppressed', 'OnAccountSuppressionList'];

interface Aviso {
  tipo: AvisoResend['type'];
  problema: EmailProblema;
  tenantId: string;
  /** Id em `emails_pedido`. */
  emailId: string;
  idExterno: string;
}

function problemaDe(aviso: AvisoResend): EmailProblema | null {
  switch (aviso.type) {
    case 'email.complained':
      return 'reclamado';
    case 'email.suppressed':
      return 'bloqueado';
    case 'email.bounced': {
      const { type, subType } = aviso.data.bounce;
      if (PASSAGEIRAS.includes(type)) return null;
      return subType && SUPRIMIDAS.includes(subType) ? 'bloqueado' : 'devolvido';
    }
  }
}

/** Aviso com utilidade, ou null (evento sem interesse, e-mail sem as nossas etiquetas, malformado). */
function lerAviso(corpo: Buffer): Aviso | null {
  let json: unknown;
  try {
    json = JSON.parse(corpo.toString('utf8'));
  } catch {
    return null;
  }
  const lido = avisoSchema.safeParse(json);
  if (!lido.success) return null;
  const problema = problemaDe(lido.data);
  if (!problema) return null;
  const { email_id: idExterno, tags } = lido.data.data;
  return { tipo: lido.data.type, problema, tenantId: tags.loja, emailId: tags.email, idExterno };
}

/**
 * Recebe os avisos de devolução, reclamação e bloqueio do Resend (etapa 6, fatia 2c; decisão 0010).
 * A assinatura vem antes de tudo (sem banco nem Redis), e o teto por IP conta só as inválidas. Grava
 * direto na linha do e-mail, sem confirmar na API do provedor: só informa o lojista, não muda o
 * pedido (exceção registrada na 0010). Nunca loga o corpo nem ids dele.
 */
@Injectable()
export class WebhooksEmailService {
  private readonly logger = new Logger(WebhooksEmailService.name);

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Pick<Configuracao, 'RESEND_SEGREDO_WEBHOOK'>,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly limites: LimitesService,
  ) {}

  /**
   * true se o aviso foi gravado agora; false se repetido ou sem utilidade. 404 sem o segredo
   * configurado; 401/429 sem assinatura válida.
   */
  async receber(cabecalhos: CabecalhosSvix, corpoBruto: Buffer | undefined): Promise<boolean> {
    const segredo = this.config.RESEND_SEGREDO_WEBHOOK;
    if (!segredo) throw new NotFoundException();
    const corpo = corpoBruto ?? Buffer.alloc(0);
    if (!assinaturaSvixValida(cabecalhos, corpo, segredo)) return this.recusar();
    const aviso = lerAviso(corpo);
    if (!aviso) return false;
    const atual = this.contexto.atual();
    return this.contexto.executar(
      {
        requestId: atual?.requestId ?? null,
        tenantId: aviso.tenantId,
        ator: { tipo: 'sistema', id: null },
        ip: atual?.ip ?? null,
      },
      // A assinatura cobre o id, que já foi conferido como texto.
      () => this.gravar(aviso, cabecalhos.id as string),
    );
  }

  private async recusar(): Promise<never> {
    const ip = this.contexto.atual()?.ip;
    // Sem o IP (proxy mal configurado), só o 401: um balde único não identifica ninguém.
    if (!ipDesconhecido(ip)) {
      const falhas = await this.limites.contarPorIp('webhook-email-falhas', redeDoIp(ip));
      if (falhas > MAX_FALHAS_POR_IP) throw new MuitasTentativasException();
    }
    this.logger.warn('webhook de e-mail com assinatura inválida');
    throw new UnauthorizedException('Assinatura inválida.');
  }

  private gravar(
    { tipo, problema, tenantId, emailId, idExterno }: Aviso,
    eventoExternoId: string,
  ): Promise<boolean> {
    return this.banco.transacao(async (tx) => {
      const daLinha = and(eq(emailsPedido.tenantId, tenantId), eq(emailsPedido.id, emailId));
      const [email] = await tx
        .select({ id: emailsPedido.id })
        .from(emailsPedido)
        .where(
          and(
            daLinha,
            // Nulo: a resposta do envio se perdeu, ou o aviso chegou antes de ela ser gravada.
            or(eq(emailsPedido.idExterno, idExterno), isNull(emailsPedido.idExterno)),
          ),
        );
      if (!email) {
        this.logger.warn('aviso de e-mail desconhecido');
        return false;
      }
      const [inserido] = await tx
        .insert(webhooksRecebidos)
        // Só o aviso normalizado, nunca o corpo do provedor.
        .values({ tenantId, provedor: PROVEDOR, eventoExternoId, corpo: { tipo, emailId } })
        .onConflictDoNothing()
        .returning({ id: webhooksRecebidos.id });
      if (!inserido) return false;
      await tx
        .update(emailsPedido)
        .set({ entrega: problema, entregaEm: new Date() })
        // A reclamação é o aviso mais grave: nada a troca.
        .where(and(daLinha, sql`${emailsPedido.entrega} is distinct from 'reclamado'`));
      return true;
    });
  }
}
