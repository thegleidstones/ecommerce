import { Inject, Injectable, Logger } from '@nestjs/common';
import { metodoPagamentoSchema } from '@ecommerce/contratos';
import { and, asc, eq, gt, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import {
  contatoLoja,
  emailsPedido,
  envioEtiquetas,
  envios,
  pagamentos,
  pedidoItens,
  pedidos,
  tenants,
} from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { TipoEmailPedido } from '../../infra/filas/filas.js';
import { POSTADAS } from '../frete/envios.js';
import { envioDoComprador } from '../pedidos/envio-do-comprador.js';
import { type ConteudoEmail, remetenteDaLoja } from './modelos/base.js';
import { pedidoCancelado } from './modelos/pedido-cancelado.js';
import { pedidoEntregue } from './modelos/pedido-entregue.js';
import { pedidoEnviado } from './modelos/pedido-enviado.js';
import { pedidoExpirado } from './modelos/pedido-expirado.js';
import { pedidoPago } from './modelos/pedido-pago.js';
import { pedidoRecebido } from './modelos/pedido-recebido.js';
import { ErroProvedorEmail, PROVEDOR_EMAIL, type ProvedorEmail } from './provedor-email.js';

/** "Recebidos" por destinatário e loja em 24 h: o checkout aceita o e-mail de outra pessoa. */
export const TETO_RECEBIDOS_POR_DESTINATARIO = 5;

/**
 * Prazo dos e-mails de um fato (pago, expirado, cancelado, enviado, entregue), contado dele. Somado às repetições
 * da fila (cerca de 6 h), fica dentro das 24 h em que o Resend lembra a chave de idempotência.
 */
export const PRAZO_EMAIL_MS = 12 * 3_600_000;

/** Endereço usado só com o provedor falso, quando EMAIL_REMETENTE não foi definida. */
export const REMETENTE_FALSO = 'pedidos@loja.invalid';

export type DesfechoEmail = 'enviado' | 'ignorado' | 'falhou' | 'ja_concluido';

type MotivoIgnorado =
  | 'pedido_nao_aguarda'
  | 'pedido_nao_pago'
  | 'prazo_vencido'
  | 'sem_cobranca'
  | 'limite_destinatario'
  | 'pedido_nao_expirado'
  | 'pedido_nao_cancelado'
  | 'sem_recebido'
  | 'pagamento_recebido'
  | 'envio_nao_postado'
  | 'envio_nao_entregue';

interface EmailPronto {
  emailId: string;
  para: string;
  remetente: string;
  responderPara: string | null;
  conteudo: ConteudoEmail;
}

type Montado = Omit<EmailPronto, 'emailId' | 'para'>;

type LinhaPedido = typeof pedidos.$inferSelect;

/** Sem data, o fato é anterior ao registro dela: conta como vencido. */
export const venceuPrazo = (fato: Date | null, agora: number) =>
  !fato || agora - fato.getTime() > PRAZO_EMAIL_MS;

/** `ana+1@x.com` e `ana+2@x.com` caem na mesma caixa: contam juntos no teto. */
const semSufixo = (email: string) => email.replace(/\+[^@]*@/, '@');

/**
 * E-mails do pedido ao comprador (etapa 6, fatias 1 e 2a; decisão 0010). Idempotente: uma linha por pedido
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
        responderPara: pronto.responderPara,
        // Fixas por linha: a repetição manda o mesmo corpo. O webhook acha a linha por elas.
        etiquetas: { loja: tenantId, email: pronto.emailId },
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
  private montar(
    tx: Transacao,
    pedido: LinhaPedido,
    tipo: TipoEmailPedido,
    agora = Date.now(),
  ): Promise<Montado | MotivoIgnorado> {
    switch (tipo) {
      case 'pedido_recebido':
        return this.montarRecebido(tx, pedido, agora);
      case 'pedido_pago':
        return this.montarPago(tx, pedido, agora);
      case 'pedido_expirado':
        return this.montarExpirado(tx, pedido, agora);
      case 'pedido_cancelado':
        return this.montarCancelado(tx, pedido, agora);
      case 'pedido_enviado':
      case 'pedido_entregue':
        return this.montarEntrega(tx, pedido, tipo, agora);
    }
  }

  private async montarPago(
    tx: Transacao,
    pedido: LinhaPedido,
    agora: number,
  ): Promise<Montado | MotivoIgnorado> {
    if (pedido.status !== 'pago' || !pedido.pagoEm) return 'pedido_nao_pago';
    if (venceuPrazo(pedido.pagoEm, agora)) return 'prazo_vencido';
    const base = await this.dadosBase(tx, pedido);
    return this.mensagem(base, pedidoPago(base));
  }

  /**
   * Só a quem recebeu o "recebido" (herda o teto por destinatário) e sem pagamento recebido: o tardio
   * sem saldo deixa o pedido expirado com o dinheiro a devolver.
   */
  private async montarExpirado(
    tx: Transacao,
    pedido: LinhaPedido,
    agora: number,
  ): Promise<Montado | MotivoIgnorado> {
    if (pedido.status !== 'expirado') return 'pedido_nao_expirado';
    if (venceuPrazo(pedido.encerradoEm, agora)) return 'prazo_vencido';
    const [recebido] = await tx
      .select({ id: emailsPedido.id })
      .from(emailsPedido)
      .where(
        and(
          eq(emailsPedido.tenantId, pedido.tenantId),
          eq(emailsPedido.pedidoId, pedido.id),
          eq(emailsPedido.tipo, 'pedido_recebido'),
          eq(emailsPedido.estado, 'enviado'),
        ),
      );
    if (!recebido) return 'sem_recebido';
    const [pagamento] = await tx
      .select({ id: pagamentos.id })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, pedido.tenantId),
          eq(pagamentos.pedidoId, pedido.id),
          inArray(pagamentos.status, ['aprovado', 'estornado']),
        ),
      )
      .limit(1);
    if (pagamento) return 'pagamento_recebido';
    const base = await this.dadosBase(tx, pedido);
    return this.mensagem(
      base,
      pedidoExpirado({
        ...base,
        metodo: metodoPagamentoSchema.parse(pedido.metodoPagamento),
      }),
    );
  }

  /**
   * Só o pedido que estava pago (etapa 5, fatia 9b). O texto sai da divergência, que não muda quando
   * o worker conclui a devolução: a repetição manda o mesmo corpo.
   */
  private async montarCancelado(
    tx: Transacao,
    pedido: LinhaPedido,
    agora: number,
  ): Promise<Montado | MotivoIgnorado> {
    if (pedido.status !== 'cancelado') return 'pedido_nao_cancelado';
    if (!pedido.pagoEm) return 'pedido_nao_pago';
    if (venceuPrazo(pedido.encerradoEm, agora)) return 'prazo_vencido';
    const [devolucao] = await tx
      .select({ id: pagamentos.id })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, pedido.tenantId),
          eq(pagamentos.pedidoId, pedido.id),
          eq(pagamentos.divergencia, 'pedido_cancelado'),
        ),
      )
      .limit(1);
    const base = await this.dadosBase(tx, pedido);
    return this.mensagem(
      base,
      pedidoCancelado({
        ...base,
        metodo: metodoPagamentoSchema.parse(pedido.metodoPagamento),
        jaDevolvido: !devolucao,
      }),
    );
  }

  /** Enviado e entregue: o envio vigente precisa estar exatamente nesse estado. */
  private async montarEntrega(
    tx: Transacao,
    pedido: LinhaPedido,
    tipo: 'pedido_enviado' | 'pedido_entregue',
    agora: number,
  ): Promise<Montado | MotivoIgnorado> {
    const { tenantId, id: pedidoId } = pedido;
    const enviado = tipo === 'pedido_enviado';
    const foraDoEstado = enviado ? 'envio_nao_postado' : 'envio_nao_entregue';
    const [envio] = await tx
      .select({ id: envios.id, postadoEm: envios.postadoEm, entregueEm: envios.entregueEm })
      .from(envios)
      .where(
        and(
          eq(envios.tenantId, tenantId),
          eq(envios.pedidoId, pedidoId),
          eq(envios.estado, enviado ? 'postado' : 'entregue'),
        ),
      )
      // Travado: o estado não muda entre esta leitura e a dos códigos.
      .for('share');
    if (!envio) return foraDoEstado;
    if (venceuPrazo(enviado ? envio.postadoEm : envio.entregueEm, agora)) return 'prazo_vencido';
    const visto = await envioDoComprador(tx, tenantId, pedidoId);
    if (!visto) return foraDoEstado;
    // Volume ainda não postado, ou cancelado: o e-mail fala de uma parte do pedido.
    const [faltando] = await tx
      .select({ id: envioEtiquetas.id })
      .from(envioEtiquetas)
      .where(
        and(
          eq(envioEtiquetas.tenantId, tenantId),
          eq(envioEtiquetas.envioId, envio.id),
          notInArray(envioEtiquetas.estado, [...POSTADAS]),
        ),
      )
      .limit(1);
    const base = await this.dadosBase(tx, pedido);
    const dados = {
      ...base,
      transportadora: visto.transportadora,
      rastreios: visto.rastreios,
      parcial: faltando !== undefined,
    };
    return this.mensagem(base, enviado ? pedidoEnviado(dados) : pedidoEntregue(dados));
  }

  private async montarRecebido(
    tx: Transacao,
    pedido: LinhaPedido,
    agora: number,
  ): Promise<Montado | MotivoIgnorado> {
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
    return this.mensagem(
      base,
      pedidoRecebido({
        ...base,
        metodo: metodoPagamentoSchema.parse(pedido.metodoPagamento),
        prazo,
        pixCopiaCola: cobranca.pixCopiaCola,
        urlPagamento: cobranca.urlPagamento,
      }),
    );
  }

  private async dadosBase(tx: Transacao, pedido: LinhaPedido) {
    const [loja] = await tx
      .select({ nome: tenants.nome, contato: contatoLoja.email })
      .from(tenants)
      .leftJoin(contatoLoja, eq(contatoLoja.tenantId, tenants.id))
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
      contato: loja!.contato,
      numero: pedido.numero,
      itens,
      freteCentavos: pedido.freteCentavos,
      totalCentavos: pedido.totalCentavos,
    };
  }

  private mensagem(
    base: { lojaNome: string; contato: string | null },
    conteudo: ConteudoEmail,
  ): Montado {
    return {
      remetente: remetenteDaLoja(base.lojaNome, this.config.EMAIL_REMETENTE ?? REMETENTE_FALSO),
      responderPara: base.contato,
      conteudo,
    };
  }
}
