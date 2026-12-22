import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { LimitesService, MuitasTentativasException } from '../../infra/auth/limites.service.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { envioEtiquetas, envios, webhooksRecebidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { ipDesconhecido, redeDoIp } from '../vitrine/rede-ip.js';
import { EVENTO_ENVIO_RASTREIO } from './envios.js';
import { ID_ETIQUETA } from './melhor-envio/etiquetas-melhor-envio.js';
import { FabricaFreteMelhorEnvio } from './melhor-envio/fabrica-frete-melhor-envio.js';

/** Assinaturas inválidas por IP na janela dos limites (15 min). */
const MAX_FALHAS_POR_IP = 30;

/** Os avisos que mudam o envio; os outros (criada, paga, gerada...) a compra já acompanha. */
const EVENTOS = ['posted', 'delivered', 'undelivered', 'cancelled'] as const;

/** Tag gravada na compra (`<loja>:<envio>:<volume>`; ver DadosEtiqueta.marcador). */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TAG = new RegExp(`^(${UUID}):(${UUID}):(\\d{1,2})$`);

/** Só o que escolhe a etiqueta: o corpo traz dado pessoal, e o estado dele nunca é usado. */
const avisoSchema = z.object({
  event: z
    .string()
    .transform((evento) => evento.replace(/^order\./, ''))
    .pipe(z.enum(EVENTOS)),
  data: z.object({
    id: z
      .union([z.string(), z.int().min(0)])
      .transform(String)
      .pipe(z.string().regex(ID_ETIQUETA)),
    tags: z.array(z.unknown()),
  }),
});

interface Aviso {
  evento: (typeof EVENTOS)[number];
  idExterno: string;
  tenantId: string;
  envioId: string;
  volume: number;
}

/** Aviso com utilidade, ou null (teste do cadastro, evento sem interesse, etiqueta de outro lugar). */
function lerAviso(corpo: Buffer): Aviso | null {
  let json: unknown;
  try {
    json = JSON.parse(corpo.toString('utf8'));
  } catch {
    return null;
  }
  const lido = avisoSchema.safeParse(json);
  if (!lido.success) return null;
  for (const item of lido.data.data.tags) {
    const tag = z.object({ tag: z.string() }).safeParse(item);
    const partes = tag.success ? TAG.exec(tag.data.tag) : null;
    if (!partes) continue;
    return {
      evento: lido.data.event,
      idExterno: lido.data.data.id,
      tenantId: partes[1]!,
      envioId: partes[2]!,
      volume: Number(partes[3]),
    };
  }
  return null;
}

/**
 * Recebe os avisos de rastreio do Melhor Envio (etapa 5, fatia 8e; decisão 0009). A assinatura vem
 * antes de tudo (sem banco nem Redis), e o teto por IP conta só as inválidas: todos os avisos vêm
 * dos mesmos IPs, sem lista publicada, e um teto geral barraria uma rajada legítima. A tag só escolhe
 * o contexto: sob a RLS daquela loja, a etiqueta tem de existir com o mesmo envio, volume e id
 * externo. Grava o webhook (deduplicado por etiqueta e evento) e o evento do outbox na mesma
 * transação; o estado quem diz é a consulta do worker. Nunca loga o corpo nem ids dele.
 */
@Injectable()
export class WebhooksFreteService {
  private readonly logger = new Logger(WebhooksFreteService.name);

  constructor(
    private readonly fabrica: FabricaFreteMelhorEnvio,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly limites: LimitesService,
  ) {}

  /** true se o aviso foi gravado agora; false se repetido ou sem utilidade. 401/429 sem assinatura. */
  async receber(assinatura: unknown, corpoBruto: Buffer | undefined): Promise<boolean> {
    const corpo = corpoBruto ?? Buffer.alloc(0);
    if (!this.fabrica.assinaturaValida(assinatura, corpo)) return this.recusar();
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
      () => this.gravar(aviso),
    );
  }

  private async recusar(): Promise<never> {
    const ip = this.contexto.atual()?.ip;
    // Sem o IP (proxy mal configurado), só o 401: um balde único não identifica ninguém.
    if (!ipDesconhecido(ip)) {
      const falhas = await this.limites.contarPorIp('webhook-frete-falhas', redeDoIp(ip));
      if (falhas > MAX_FALHAS_POR_IP) throw new MuitasTentativasException();
    }
    this.logger.warn('webhook de frete com assinatura inválida');
    throw new UnauthorizedException('Assinatura inválida.');
  }

  private async gravar({ evento, idExterno, tenantId, envioId, volume }: Aviso): Promise<boolean> {
    return this.banco.transacao(async (tx) => {
      const provedor = this.fabrica.nome;
      const [etiqueta] = await tx
        .select({ id: envioEtiquetas.id })
        .from(envioEtiquetas)
        .innerJoin(
          envios,
          and(eq(envios.tenantId, envioEtiquetas.tenantId), eq(envios.id, envioEtiquetas.envioId)),
        )
        .where(
          and(
            eq(envioEtiquetas.tenantId, tenantId),
            eq(envioEtiquetas.envioId, envioId),
            eq(envioEtiquetas.volume, volume),
            eq(envioEtiquetas.idExterno, idExterno),
            eq(envios.provedor, provedor),
          ),
        );
      if (!etiqueta) {
        this.logger.warn('aviso de rastreio de etiqueta desconhecida');
        return false;
      }
      const eventoExternoId = `${idExterno}:${evento}`;
      const [inserido] = await tx
        .insert(webhooksRecebidos)
        .values({
          tenantId,
          provedor,
          eventoExternoId,
          // Só o aviso normalizado, nunca o corpo do provedor.
          corpo: { evento, idExterno, envioId, volume },
        })
        .onConflictDoNothing()
        .returning({ id: webhooksRecebidos.id });
      if (!inserido) return false;
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: EVENTO_ENVIO_RASTREIO,
        agregadoId: envioId,
        dados: { envioId },
        chaveIdempotencia: `${EVENTO_ENVIO_RASTREIO}:${eventoExternoId}`,
      });
      return true;
    });
  }
}
