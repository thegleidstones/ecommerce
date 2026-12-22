import { Injectable, Logger } from '@nestjs/common';
import {
  type MetodoPagamento,
  metodoPagamentoSchema,
  pixCopiaColaSchema,
  urlPagamentoSchema,
} from '@ecommerce/contratos';
import { UnrecoverableError } from 'bullmq';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import { validarBrCode } from './br-code.js';
import { chaveCobranca } from './chave-cobranca.js';
import {
  type ClienteCobranca,
  type CobrancaCriada,
  ErroProvedorPagamento,
  type ProvedorPagamento,
} from './provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/** Status de pagamento que ocupam o lugar da cobrança viva (índice pagamentos_pedido_vivo_key). */
export const STATUS_PAGAMENTO_VIVO = ['pendente', 'aprovado'] as const;

/**
 * Folga entre o fim do Pix e o fim da reserva do pedido: o comprador não consegue pagar depois que a
 * reserva vence, mesmo com atraso do webhook ou da confirmação. Com menos que isso, não cobra.
 */
export const FOLGA_PIX_MS = 3 * 60_000;

/**
 * Folga por método (etapa 5, fatia 4a). Cartão: nenhuma, porque o prazo no Asaas é só a data
 * (`dueDate`); quem fecha a fatura no fim da reserva é a expiração, que cancela a cobrança.
 */
export const FOLGA_COBRANCA_MS: Record<MetodoPagamento, number> = {
  pix: FOLGA_PIX_MS,
  cartao: 0,
};

/**
 * Margem mínima entre o pedido do consumidor e o fim da reserva, para qualquer método: cobre o
 * tempo da chamada ao provedor e das repetições da fila. Com menos que isso, não cobra (revisão de
 * segurança da 4a, M1: no cartão, sem folga, a fatura nasceria depois de o pedido expirar).
 */
export const MARGEM_MINIMA_COBRANCA_MS = 3 * 60_000;

/** Cobrança a pedir ao provedor: a linha `pendente` já gravada, ainda sem id externo. */
interface CobrancaAPedir {
  pagamentoId: string;
  /** Provedor gravado no pagamento: o ativo da loja quando a linha nasceu. */
  provedor: string;
  pedidoId: string;
  metodo: MetodoPagamento;
  chaveIdempotencia: string;
  valorCentavos: number;
  expiraEm: Date;
  /** Lido do pedido sob RLS; só vai ao provedor (nunca a log nem a evento). */
  cliente: ClienteCobranca;
}

/**
 * Cria a cobrança (Pix, ou cartão pela fatura hospedada) de um pedido novo (`pedido.criado`; fatia 4a, decisão 0006). Idempotente e
 * guardado pelo estado: o mesmo evento em dois workers gera uma única cobrança (chave determinística
 * no provedor e índice de uma cobrança viva por pedido no banco).
 *   1. Numa transação, relê o pedido sob RLS e grava (ou reaproveita) o pagamento `pendente`, com o
 *      provedor da integração ativa da loja (decisão 0008). Sem integração ativa: não cobra.
 *   2. Fora de transação, pede a cobrança ao provedor (timeout e repetições com a fila `eventos`).
 *   3. Noutra transação, grava id externo, código Pix ou página de pagamento e prazo, e o evento
 *      `pagamento.criado`.
 * Erro não repetível do provedor cancela o pagamento e vira UnrecoverableError (vai para os
 * problemas do Master). Reenviado de lá, o passo 1 reabre esse pagamento e cobra com a mesma chave.
 */
@Injectable()
export class CobrancaPedidoConsumidor implements ConsumidorEvento {
  readonly nome = 'cobranca-pedido';
  readonly tipos: readonly string[] = ['pedido.criado'];
  private readonly logger = new Logger(CobrancaPedidoConsumidor.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly provedores: ResolvedorProvedorPagamento,
  ) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    // O pedido é o agregado do evento; a loja vem do contexto do job, nunca dos dados.
    const pedidoId = evento.agregadoId;
    const tenantId = this.contexto.tenantIdObrigatorio();

    // Leitura da integração antes da transação do pedido (cada uma na sua transação curta).
    const ativo = await this.provedores.daLoja(tenantId);
    const aPedir = await this.banco.transacao((tx) =>
      this.prepararCobranca(tx, tenantId, pedidoId, ativo?.nome ?? null),
    );
    if (aPedir === 'sem_provedor') {
      // A loja desligou a integração entre o checkout e a cobrança: o pedido expira sozinho.
      this.logger.warn({ pedidoId }, 'loja sem integração de pagamento ativa: pedido sem cobrança');
      throw new UnrecoverableError('provedor_pagamento:sem_integracao');
    }
    if (!aPedir) return;

    // Pagamento gravado numa tentativa anterior, com outro provedor: segue com o dele.
    const provedor =
      ativo && ativo.nome === aPedir.provedor
        ? ativo
        : await this.provedores.daLoja(tenantId, aPedir.provedor);
    if (!provedor) {
      await this.banco.transacao((tx) => this.cancelarCobranca(tx, tenantId, aPedir));
      this.logger.warn({ pedidoId }, 'provedor do pagamento indisponível na loja');
      throw new UnrecoverableError('provedor_pagamento:sem_integracao');
    }

    let criada: CobrancaCriada;
    try {
      criada = await provedor.criarCobranca({
        chaveIdempotencia: aPedir.chaveIdempotencia,
        valorCentavos: aPedir.valorCentavos,
        metodo: aPedir.metodo,
        expiraEm: aPedir.expiraEm,
        cliente: aPedir.cliente,
      });
      conferirCobrancaCriada(aPedir.metodo, provedor.nome, criada);
    } catch (erro) {
      if (erro instanceof ErroProvedorPagamento && !erro.repetivel) {
        // Estado final: libera o lugar da cobrança viva e a página para de esperar o código.
        await this.banco.transacao((tx) => this.cancelarCobranca(tx, tenantId, aPedir));
        this.logger.warn({ pedidoId, codigo: erro.codigo }, 'cobrança recusada pelo provedor');
        // Só o código normalizado: nunca a resposta do provedor.
        throw new UnrecoverableError(`provedor_pagamento:${erro.codigo}`);
      }
      throw erro;
    }

    const desfecho = await this.banco.transacao((tx) =>
      this.gravarCobranca(tx, tenantId, aPedir, criada),
    );
    if (desfecho === 'cancelar')
      await this.cancelarFaturaTardia(tenantId, provedor, aPedir, criada);
  }

  /**
   * Fatura de cartão que chegou depois de o pedido expirar (M1 da revisão da 4a): cancela no
   * provedor, fora de transação. Cancelada: o pagamento passa a `cancelado`. Erro ou outro
   * desfecho: fica `pendente` com o id externo, e a reconsulta da expiração tenta de novo.
   */
  private async cancelarFaturaTardia(
    tenantId: string,
    provedor: ProvedorPagamento,
    aPedir: CobrancaAPedir,
    criada: CobrancaCriada,
  ): Promise<void> {
    try {
      if ((await provedor.cancelarCobranca(criada.idExterno)) !== 'cancelada') return;
    } catch (erro) {
      this.logger.warn(
        {
          pagamentoId: aPedir.pagamentoId,
          erro: erro instanceof Error ? erro.name : 'desconhecido',
        },
        'fatura tardia não cancelada: fica para a reconsulta',
      );
      return;
    }
    await this.banco.transacao((tx) =>
      tx
        .update(pagamentos)
        .set({ status: 'cancelado' })
        .where(
          and(
            eq(pagamentos.tenantId, tenantId),
            eq(pagamentos.id, aPedir.pagamentoId),
            eq(pagamentos.status, 'pendente'),
          ),
        ),
    );
  }

  /**
   * Passo 1. null quando não há nada a fazer (pedido encerrado, vencido ou já cobrado);
   * `sem_provedor` quando falta criar o pagamento e a loja não tem integração ativa.
   */
  private async prepararCobranca(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
    provedorAtivo: string | null,
  ): Promise<CobrancaAPedir | 'sem_provedor' | null> {
    const [pedido] = await tx
      .select({
        status: pedidos.status,
        metodo: pedidos.metodoPagamento,
        totalCentavos: pedidos.totalCentavos,
        expiraEm: pedidos.expiraEm,
        clienteNome: pedidos.clienteNome,
        clienteCpf: pedidos.clienteCpf,
        clienteEmail: pedidos.clienteEmail,
      })
      .from(pedidos)
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)));
    if (!pedido) {
      this.logger.warn({ pedidoId }, 'pedido do evento não encontrado na loja');
      return null;
    }
    const metodo = metodoPagamentoSchema.safeParse(pedido.metodo);
    if (!metodo.success || pedido.totalCentavos <= 0) {
      // Pedido de valor zero não tem o que cobrar.
      this.logger.warn({ pedidoId }, 'pedido sem cobrança possível');
      return null;
    }
    if (
      pedido.status !== 'aguardando_pagamento' ||
      pedido.expiraEm.getTime() -
        Math.max(FOLGA_COBRANCA_MS[metodo.data], MARGEM_MINIMA_COBRANCA_MS) <=
        Date.now()
    ) {
      return null;
    }

    const existente = await this.cobrancaViva(tx, tenantId, pedidoId);
    if (existente) return existente.idExterno ? null : paraPedir(existente, pedidoId, pedido);
    if (!provedorAtivo) return 'sem_provedor';

    const reaberto = await this.reabrirRecusada(tx, tenantId, pedidoId);
    if (reaberto) {
      this.logger.log({ pedidoId, pagamentoId: reaberto.id }, 'cobrança recusada reaberta');
      return paraPedir(reaberto, pedidoId, pedido);
    }

    const [inserido] = await tx
      .insert(pagamentos)
      .values({
        tenantId,
        pedidoId,
        provedor: provedorAtivo,
        chaveIdempotencia: chaveCobranca(pedidoId),
        metodo: metodo.data,
        valorCentavos: pedido.totalCentavos,
      })
      // Outro worker gravou ou reabriu primeiro (índice da cobrança viva ou chave): relê a dele.
      .onConflictDoNothing()
      .returning();
    if (inserido) return paraPedir(inserido, pedidoId, pedido);

    const vencedor = await this.cobrancaViva(tx, tenantId, pedidoId);
    return vencedor && !vencedor.idExterno ? paraPedir(vencedor, pedidoId, pedido) : null;
  }

  /**
   * Cobrança que o provedor recusou em definitivo (`cancelarCobranca`), num evento reenviado pelo
   * Master: volta a `pendente` com a mesma chave. A cobrança pode já existir no provedor (a recusa
   * veio num passo seguinte): pela chave, ele devolve a mesma. Com id externo gravado, não reabre.
   */
  private async reabrirRecusada(tx: Transacao, tenantId: string, pedidoId: string) {
    const [linha] = await tx
      .update(pagamentos)
      .set({ status: 'pendente' })
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.chaveIdempotencia, chaveCobranca(pedidoId)),
          eq(pagamentos.status, 'cancelado'),
          isNull(pagamentos.idExterno),
        ),
      )
      .returning();
    return linha;
  }

  private async cobrancaViva(tx: Transacao, tenantId: string, pedidoId: string) {
    const [linha] = await tx
      .select()
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.pedidoId, pedidoId),
          inArray(pagamentos.status, [...STATUS_PAGAMENTO_VIVO]),
        ),
      )
      .orderBy(desc(pagamentos.createdAt))
      .limit(1);
    return linha;
  }

  /** Erro não repetível: a cobrança sem id externo vira `cancelado` (`reabrirRecusada` a retoma). */
  private async cancelarCobranca(tx: Transacao, tenantId: string, aPedir: CobrancaAPedir) {
    await tx
      .update(pagamentos)
      .set({ status: 'cancelado' })
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.id, aPedir.pagamentoId),
          eq(pagamentos.status, 'pendente'),
          isNull(pagamentos.idExterno),
        ),
      );
  }

  /**
   * Passo 3. Só quem grava o id externo grava o evento (e a chave do evento é única). Relê o pedido
   * travado (a mesma ordem da expiração: pedido, depois pagamento). Cartão de pedido que não aguarda
   * mais ou já venceu: grava o id externo sem a página e devolve `cancelar`.
   */
  private async gravarCobranca(
    tx: Transacao,
    tenantId: string,
    aPedir: CobrancaAPedir,
    criada: CobrancaCriada,
  ): Promise<'gravado' | 'cancelar' | null> {
    const [pedido] = await tx
      .select({ status: pedidos.status, expiraEm: pedidos.expiraEm })
      .from(pedidos)
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, aPedir.pedidoId)))
      .for('update');
    const aberto =
      pedido?.status === 'aguardando_pagamento' && pedido.expiraEm.getTime() > Date.now();
    const cancelar = aPedir.metodo === 'cartao' && !aberto;
    const [gravado] = await tx
      .update(pagamentos)
      .set({
        idExterno: criada.idExterno,
        pixCopiaCola: criada.pixCopiaCola,
        urlPagamento: cancelar ? null : criada.urlPagamento,
        expiraEm: aPedir.expiraEm,
      })
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.id, aPedir.pagamentoId),
          eq(pagamentos.status, 'pendente'),
          isNull(pagamentos.idExterno),
        ),
      )
      .returning({ id: pagamentos.id });
    if (!gravado) {
      const [atual] = await tx
        .select({ status: pagamentos.status, idExterno: pagamentos.idExterno })
        .from(pagamentos)
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, aPedir.pagamentoId)));
      // Outra entrega recebeu uma recusa e cancelou a linha durante a chamada. Sem o erro, a
      // cobrança criada se perderia em silêncio; a repetição reabre a linha e a reencontra.
      if (aberto && atual?.status === 'cancelado' && atual.idExterno === null) {
        throw new Error('Pagamento cancelado durante a criação da cobrança.');
      }
      return null;
    }

    // Sem dado pessoal, código Pix nem página de pagamento no evento: só ids, método e valor.
    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: 'pagamento.criado',
      agregadoId: aPedir.pagamentoId,
      dados: {
        pagamentoId: aPedir.pagamentoId,
        pedidoId: aPedir.pedidoId,
        metodo: aPedir.metodo,
        valorCentavos: aPedir.valorCentavos,
      },
      chaveIdempotencia: `pagamento.criado:${aPedir.pagamentoId}`,
    });
    return cancelar ? 'cancelar' : 'gravado';
  }
}

/**
 * O que o provedor devolveu vai para o banco e para a página: fora do formato, é erro dele (não
 * repetível). Pix: código no formato e, no provedor real, BR Code válido (só o falso devolve o
 * código fictício PIX-DE-TESTE-NAO-PAGAR). Cartão: sem código, e página https no formato do
 * contrato (o adaptador já conferiu o host); só o falso não tem página.
 */
export function conferirCobrancaCriada(
  metodo: MetodoPagamento,
  nomeProvedor: string,
  criada: CobrancaCriada,
): void {
  if (metodo === 'pix') {
    if (
      !pixCopiaColaSchema.safeParse(criada.pixCopiaCola).success ||
      criada.urlPagamento !== null
    ) {
      throw new ErroProvedorPagamento('pix_invalido', 'Código Pix fora do formato.', false);
    }
    if (nomeProvedor !== 'falso' && !validarBrCode(criada.pixCopiaCola!)) {
      throw new ErroProvedorPagamento('pix_invalido', 'Código Pix não é um BR Code válido.', false);
    }
    return;
  }
  const semPagina = criada.urlPagamento === null;
  if (
    criada.pixCopiaCola !== null ||
    (semPagina && nomeProvedor !== 'falso') ||
    (!semPagina && !urlPagamentoSchema.safeParse(criada.urlPagamento).success)
  ) {
    throw new ErroProvedorPagamento('fatura_invalida', 'Página de pagamento inválida.', false);
  }
}

function paraPedir(
  pagamento: {
    id: string;
    provedor: string;
    metodo: string;
    chaveIdempotencia: string;
    valorCentavos: number;
  },
  pedidoId: string,
  pedido: { expiraEm: Date; clienteNome: string; clienteCpf: string; clienteEmail: string },
): CobrancaAPedir {
  const metodo = metodoPagamentoSchema.parse(pagamento.metodo);
  return {
    pagamentoId: pagamento.id,
    provedor: pagamento.provedor,
    pedidoId,
    metodo,
    chaveIdempotencia: pagamento.chaveIdempotencia,
    valorCentavos: pagamento.valorCentavos,
    // O Pix vence antes da reserva (FOLGA_COBRANCA_MS).
    expiraEm: new Date(pedido.expiraEm.getTime() - FOLGA_COBRANCA_MS[metodo]),
    cliente: { nome: pedido.clienteNome, cpf: pedido.clienteCpf, email: pedido.clienteEmail },
  };
}
