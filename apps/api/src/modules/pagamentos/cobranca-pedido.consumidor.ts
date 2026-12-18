import { Injectable, Logger } from '@nestjs/common';
import { pixCopiaColaSchema } from '@ecommerce/contratos';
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
} from './provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/** Status de pagamento que ocupam o lugar da cobrança viva (índice pagamentos_pedido_vivo_key). */
export const STATUS_PAGAMENTO_VIVO = ['pendente', 'aprovado'] as const;

/**
 * Folga entre o fim do Pix e o fim da reserva do pedido: o comprador não consegue pagar depois que a
 * reserva vence, mesmo com atraso do webhook ou da confirmação. Com menos que isso, não cobra.
 */
export const FOLGA_PIX_MS = 3 * 60_000;

/** Cobrança a pedir ao provedor: a linha `pendente` já gravada, ainda sem id externo. */
interface CobrancaAPedir {
  pagamentoId: string;
  /** Provedor gravado no pagamento: o ativo da loja quando a linha nasceu. */
  provedor: string;
  pedidoId: string;
  chaveIdempotencia: string;
  valorCentavos: number;
  expiraEm: Date;
  /** Lido do pedido sob RLS; só vai ao provedor (nunca a log nem a evento). */
  cliente: ClienteCobranca;
}

/**
 * Cria a cobrança Pix de um pedido novo (`pedido.criado`; fatia 4a, decisão 0006). Idempotente e
 * guardado pelo estado: o mesmo evento em dois workers gera uma única cobrança (chave determinística
 * no provedor e índice de uma cobrança viva por pedido no banco).
 *   1. Numa transação, relê o pedido sob RLS e grava (ou reaproveita) o pagamento `pendente`, com o
 *      provedor da integração ativa da loja (decisão 0008). Sem integração ativa: não cobra.
 *   2. Fora de transação, pede a cobrança ao provedor (timeout e repetições com a fila `eventos`).
 *   3. Noutra transação, grava id externo, código Pix e prazo, e o evento `pagamento.criado`.
 * Erro não repetível do provedor vira UnrecoverableError (vai para `eventos-problema`).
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
        metodo: 'pix',
        expiraEm: aPedir.expiraEm,
        cliente: aPedir.cliente,
      });
      // O código vai para o banco e para a página: fora do formato, é erro do provedor.
      if (!pixCopiaColaSchema.safeParse(criada.pixCopiaCola).success) {
        throw new ErroProvedorPagamento('pix_invalido', 'Código Pix fora do formato.', false);
      }
      // Provedor real: o código precisa ser um BR Code válido (CRC e campos). Só o falso devolve o
      // código fictício PIX-DE-TESTE-NAO-PAGAR.
      if (provedor.nome !== 'falso' && !validarBrCode(criada.pixCopiaCola!)) {
        throw new ErroProvedorPagamento(
          'pix_invalido',
          'Código Pix não é um BR Code válido.',
          false,
        );
      }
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

    await this.banco.transacao((tx) => this.gravarCobranca(tx, tenantId, aPedir, criada));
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
    if (
      pedido.status !== 'aguardando_pagamento' ||
      pedido.expiraEm.getTime() - FOLGA_PIX_MS <= Date.now()
    ) {
      return null;
    }
    if (pedido.metodo !== 'pix' || pedido.totalCentavos <= 0) {
      // Cartão espera o gateway real; pedido de valor zero não tem o que cobrar.
      this.logger.warn({ pedidoId }, 'pedido sem cobrança Pix possível');
      return null;
    }

    const existente = await this.cobrancaViva(tx, tenantId, pedidoId);
    if (existente) return existente.idExterno ? null : paraPedir(existente, pedidoId, pedido);
    if (!provedorAtivo) return 'sem_provedor';

    const [inserido] = await tx
      .insert(pagamentos)
      .values({
        tenantId,
        pedidoId,
        provedor: provedorAtivo,
        chaveIdempotencia: chaveCobranca(pedidoId),
        metodo: 'pix',
        valorCentavos: pedido.totalCentavos,
      })
      // Outro worker gravou primeiro (índice da cobrança viva ou chave): relê a dele.
      .onConflictDoNothing()
      .returning();
    if (inserido) return paraPedir(inserido, pedidoId, pedido);

    const vencedor = await this.cobrancaViva(tx, tenantId, pedidoId);
    return vencedor && !vencedor.idExterno ? paraPedir(vencedor, pedidoId, pedido) : null;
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

  /** Erro não repetível: a cobrança sem id externo vira `cancelado` (nova tentativa, só com outra chave). */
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

  /** Passo 3. Só quem grava o id externo grava o evento (e a chave do evento é única). */
  private async gravarCobranca(
    tx: Transacao,
    tenantId: string,
    aPedir: CobrancaAPedir,
    criada: CobrancaCriada,
  ): Promise<void> {
    const [gravado] = await tx
      .update(pagamentos)
      .set({
        idExterno: criada.idExterno,
        pixCopiaCola: criada.pixCopiaCola,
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
    if (!gravado) return;

    // Sem dado pessoal nem código Pix no evento: só ids e valor.
    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: 'pagamento.criado',
      agregadoId: aPedir.pagamentoId,
      dados: {
        pagamentoId: aPedir.pagamentoId,
        pedidoId: aPedir.pedidoId,
        metodo: 'pix',
        valorCentavos: aPedir.valorCentavos,
      },
      chaveIdempotencia: `pagamento.criado:${aPedir.pagamentoId}`,
    });
  }
}

function paraPedir(
  pagamento: { id: string; provedor: string; chaveIdempotencia: string; valorCentavos: number },
  pedidoId: string,
  pedido: { expiraEm: Date; clienteNome: string; clienteCpf: string; clienteEmail: string },
): CobrancaAPedir {
  return {
    pagamentoId: pagamento.id,
    provedor: pagamento.provedor,
    pedidoId,
    chaveIdempotencia: pagamento.chaveIdempotencia,
    valorCentavos: pagamento.valorCentavos,
    // O Pix vence antes da reserva (FOLGA_PIX_MS).
    expiraEm: new Date(pedido.expiraEm.getTime() - FOLGA_PIX_MS),
    cliente: { nome: pedido.clienteNome, cpf: pedido.clienteCpf, email: pedido.clienteEmail },
  };
}
