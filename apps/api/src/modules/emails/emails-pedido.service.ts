import { Inject, Injectable, Logger } from '@nestjs/common';
import { metodoPagamentoSchema } from '@ecommerce/contratos';
import { and, asc, eq, gt, ne, sql } from 'drizzle-orm';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import {
  emailsPedido,
  pagamentos,
  pedidoItens,
  pedidos,
  tenants,
} from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { TipoEmailPedido } from '../../infra/filas/filas.js';
import { type ConteudoEmail, remetenteDaLoja } from './modelos/base.js';
import { pedidoPago } from './modelos/pedido-pago.js';
import { pedidoRecebido } from './modelos/pedido-recebido.js';
import { ErroProvedorEmail, PROVEDOR_EMAIL, type ProvedorEmail } from './provedor-email.js';

/** "Recebidos" por destinatário e loja em 24 h: o checkout aceita o e-mail de outra pessoa. */
export const TETO_RECEBIDOS_POR_DESTINATARIO = 5;

/**
 * Prazo do "pago", contado de `pago_em`. Somado às repetições da fila (cerca de 6 h), fica dentro das
 * 24 h em que o Resend lembra a chave de idempotência.
 */
export const PRAZO_EMAIL_PAGO_MS = 12 * 3_600_000;

/** Endereço usado só com o provedor falso, quando EMAIL_REMETENTE não foi definida. */
const REMETENTE_FALSO = 'pedidos@loja.invalid';

export type DesfechoEmail = 'enviado' | 'ignorado' | 'falhou' | 'ja_concluido';

type MotivoIgnorado =
  | 'pedido_nao_aguarda'
  | 'pedido_nao_pago'
  | 'prazo_vencido'
  | 'sem_cobranca'
  | 'limite_destinatario';

interface EmailPronto {
  emailId: string;
  para: string;
  remetente: string;
  conteudo: ConteudoEmail;
}

type LinhaPedido = typeof pedidos.$inferSelect;

/** `ana+1@x.com` e `ana+2@x.com` caem na mesma caixa: contam juntos no teto. */
const semSufixo = (email: string) => email.replace(/\+[^@]*@/, '@');

/**
 * E-mails do pedido ao comprador (etapa 6, fatia 1; decisão 0010). Idempotente: uma linha por pedido
 * e tipo, cujo id é a chave de idempotência no provedor.
 *   1. Numa transação, relê o pedido sob RLS, cria (ou reaproveita) a linha e confere o estado, o
 *      prazo e o teto; fora deles, `ignorado`.
 *   2. Fora de transação, envia.
 *   3. Noutra transação, grava o desfecho. Erro repetível mantém `pendente` e sobe para a fila.
 */
@Injectable()
export class EmailsPedidoService {
  private readonly logger = new Logger(EmailsPedidoService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    @Inject(PROVEDOR_EMAIL) private readonly provedor: ProvedorEmail,
    @Inject(CONFIGURACAO) private readonly config: Pick<Configuracao, 'EMAIL_REMETENTE'>,
  ) {}

  async enviar(pedidoId: string, tipo: TipoEmailPedido): Promise<DesfechoEmail> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const pronto = await this.banco.transacao((tx) => this.preparar(tx, tenantId, pedidoId, tipo));
    if (typeof pronto === 'string') return pronto;

    let idExterno: string | null;
    try {
      ({ idExterno } = await this.provedor.enviar({
        chaveIdempotencia: pronto.emailId,
        tipo,
        remetente: pronto.remetente,
        para: pronto.para,
        ...pronto.conteudo,
      }));
    } catch (erro) {
      if (!(erro instanceof ErroProvedorEmail)) throw erro;
      const estado = erro.repetivel ? 'pendente' : 'falhou';
      await this.concluir(pedidoId, tipo, {
        estado,
        provedor: this.provedor.nome,
        erroCodigo: erro.codigo,
      });
      if (erro.repetivel) throw erro;
      this.logger.warn({ pedidoId, tipo, codigo: erro.codigo }, 'e-mail do pedido não enviado');
      return 'falhou';
    }

    await this.concluir(pedidoId, tipo, {
      estado: 'enviado',
      provedor: this.provedor.nome,
      idExterno,
      erroCodigo: null,
      enviadoEm: new Date(),
    });
    return 'enviado';
  }

  /** Tentativas da fila esgotadas: a linha ainda pendente vira `falhou`. */
  async desistir(pedidoId: string, tipo: TipoEmailPedido, codigo: string): Promise<void> {
    await this.concluir(pedidoId, tipo, { estado: 'falhou', erroCodigo: codigo });
    this.logger.warn({ pedidoId, tipo, codigo }, 'e-mail do pedido: tentativas esgotadas');
  }

  /** Só altera a linha ainda pendente: o desfecho de outro processo nunca é sobrescrito. */
  private async concluir(
    pedidoId: string,
    tipo: TipoEmailPedido,
    valores: Partial<typeof emailsPedido.$inferInsert>,
  ): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    await this.banco.transacao((tx) =>
      tx
        .update(emailsPedido)
        .set(valores)
        .where(
          and(
            eq(emailsPedido.tenantId, tenantId),
            eq(emailsPedido.pedidoId, pedidoId),
            eq(emailsPedido.tipo, tipo),
            eq(emailsPedido.estado, 'pendente'),
          ),
        ),
    );
  }

  private async preparar(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
    tipo: TipoEmailPedido,
  ): Promise<EmailPronto | 'ignorado' | 'ja_concluido'> {
    const [pedido] = await tx
      .select()
      .from(pedidos)
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)));
    if (!pedido) {
      this.logger.warn({ pedidoId, tipo }, 'pedido do e-mail não encontrado na loja');
      return 'ignorado';
    }

    if (tipo === 'pedido_recebido') {
      // Um de cada vez por destinatário: sem isso, dois pedidos simultâneos passariam do teto.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`emails_pedido:${tenantId}:${semSufixo(pedido.clienteEmail)}`}, 0))`,
      );
    }
    const [nova] = await tx
      .insert(emailsPedido)
      .values({ tenantId, pedidoId, tipo })
      .onConflictDoNothing({
        target: [emailsPedido.tenantId, emailsPedido.pedidoId, emailsPedido.tipo],
      })
      .returning({ id: emailsPedido.id, estado: emailsPedido.estado });
    const [linha] = nova
      ? [nova]
      : await tx
          .select({ id: emailsPedido.id, estado: emailsPedido.estado })
          .from(emailsPedido)
          .where(
            and(
              eq(emailsPedido.tenantId, tenantId),
              eq(emailsPedido.pedidoId, pedidoId),
              eq(emailsPedido.tipo, tipo),
            ),
          );
    if (!linha || linha.estado !== 'pendente') return 'ja_concluido';

    // O teto só é conferido ao criar a linha: a repetição da fila já passou por ele.
    const motivoOuConteudo =
      nova && tipo === 'pedido_recebido' && (await this.passouDoTeto(tx, pedido, nova.id))
        ? 'limite_destinatario'
        : await this.montar(tx, pedido, tipo);
    if (typeof motivoOuConteudo === 'string') {
      await tx
        .update(emailsPedido)
        .set({ estado: 'ignorado', erroCodigo: motivoOuConteudo })
        .where(and(eq(emailsPedido.tenantId, tenantId), eq(emailsPedido.id, linha.id)));
      return 'ignorado';
    }
    return { emailId: linha.id, para: pedido.clienteEmail, ...motivoOuConteudo };
  }

  private async passouDoTeto(
    tx: Transacao,
    { tenantId, clienteEmail }: LinhaPedido,
    emailId: string,
  ): Promise<boolean> {
    const anteriores = await tx
      .select({ id: emailsPedido.id })
      .from(emailsPedido)
      .innerJoin(
        pedidos,
        and(eq(pedidos.tenantId, emailsPedido.tenantId), eq(pedidos.id, emailsPedido.pedidoId)),
      )
      .where(
        and(
          eq(emailsPedido.tenantId, tenantId),
          eq(emailsPedido.tipo, 'pedido_recebido'),
          gt(emailsPedido.createdAt, sql`now() - interval '24 hours'`),
          ne(emailsPedido.estado, 'ignorado'),
          ne(emailsPedido.id, emailId),
          // Mesma regra de semSufixo.
          sql`regexp_replace(${pedidos.clienteEmail}, '\\+[^@]*@', '@') = ${semSufixo(clienteEmail)}`,
        ),
      )
      .limit(TETO_RECEBIDOS_POR_DESTINATARIO);
    return anteriores.length >= TETO_RECEBIDOS_POR_DESTINATARIO;
  }

  /** Confere o estado e o prazo e monta a mensagem; devolve o motivo quando não cabe enviar. */
  private async montar(
    tx: Transacao,
    pedido: LinhaPedido,
    tipo: TipoEmailPedido,
    agora = Date.now(),
  ): Promise<Pick<EmailPronto, 'remetente' | 'conteudo'> | MotivoIgnorado> {
    if (tipo === 'pedido_pago') {
      if (pedido.status !== 'pago' || !pedido.pagoEm) return 'pedido_nao_pago';
      if (agora - pedido.pagoEm.getTime() > PRAZO_EMAIL_PAGO_MS) return 'prazo_vencido';
      const base = await this.dadosBase(tx, pedido);
      return { remetente: this.remetente(base.lojaNome), conteudo: pedidoPago(base) };
    }

    if (pedido.status !== 'aguardando_pagamento') return 'pedido_nao_aguarda';
    const [cobranca] = await tx
      .select({
        pixCopiaCola: pagamentos.pixCopiaCola,
        urlPagamento: pagamentos.urlPagamento,
        expiraEm: pagamentos.expiraEm,
        idExterno: pagamentos.idExterno,
      })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, pedido.tenantId),
          eq(pagamentos.pedidoId, pedido.id),
          // No máximo uma cobrança viva por pedido (pagamentos_pedido_vivo_key).
          eq(pagamentos.status, 'pendente'),
        ),
      );
    if (!cobranca?.idExterno) return 'sem_cobranca';
    // O Pix vence um pouco antes da reserva.
    const prazo = new Date(
      Math.min(pedido.expiraEm.getTime(), (cobranca.expiraEm ?? pedido.expiraEm).getTime()),
    );
    if (prazo.getTime() <= agora) return 'prazo_vencido';
    const base = await this.dadosBase(tx, pedido);
    return {
      remetente: this.remetente(base.lojaNome),
      conteudo: pedidoRecebido({
        ...base,
        metodo: metodoPagamentoSchema.parse(pedido.metodoPagamento),
        prazo,
        pixCopiaCola: cobranca.pixCopiaCola,
        urlPagamento: cobranca.urlPagamento,
      }),
    };
  }

  private async dadosBase(tx: Transacao, pedido: LinhaPedido) {
    const [loja] = await tx
      .select({ nome: tenants.nome })
      .from(tenants)
      .where(eq(tenants.id, pedido.tenantId));
    // Ordem fixa: a repetição precisa mandar o mesmo corpo.
    const itens = await tx
      .select({
        produtoNome: pedidoItens.produtoNome,
        variacaoDescricao: pedidoItens.variacaoDescricao,
        quantidade: pedidoItens.quantidade,
        totalCentavos: pedidoItens.totalCentavos,
      })
      .from(pedidoItens)
      .where(and(eq(pedidoItens.tenantId, pedido.tenantId), eq(pedidoItens.pedidoId, pedido.id)))
      .orderBy(asc(pedidoItens.variacaoId));
    return {
      lojaNome: loja!.nome,
      numero: pedido.numero,
      itens,
      freteCentavos: pedido.freteCentavos,
      totalCentavos: pedido.totalCentavos,
    };
  }

  private remetente(lojaNome: string): string {
    return remetenteDaLoja(lojaNome, this.config.EMAIL_REMETENTE ?? REMETENTE_FALSO);
  }
}
