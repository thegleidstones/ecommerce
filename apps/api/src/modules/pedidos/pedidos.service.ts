import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type ClienteCheckout,
  type EnderecoEntrega,
  type EnvioComprador,
  enderecoEntregaSchema,
  type MetodoPagamento,
  type PagamentoPedido,
  type PedidoResposta,
  type StatusPedido,
  statusPedidoSchema,
  metodoPagamentoSchema,
  statusPagamentoSchema,
  VALIDADE_RESERVA_MIN,
} from '@ecommerce/contratos';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import {
  pagamentos,
  pedidoItens,
  pedidos,
  pedidosNumeracao,
} from '../../infra/banco/schema/index.js';
import { EstoqueService } from '../catalogo/estoque.service.js';
import { type FreteDoPedido, freteDoPedidoSchema } from '../frete/frete-do-pedido.js';
import { envioDoComprador } from './envio-do-comprador.js';
import { efeitoNasReservas, transicaoPermitida } from './transicoes-pedido.js';

type LinhaPedido = typeof pedidos.$inferSelect;
type LinhaItem = typeof pedidoItens.$inferSelect;

/** Item já resolvido pelo checkout (preço e nomes relidos do banco, nunca do corpo). */
export interface ItemNovoPedido {
  variacaoId: string;
  produtoNome: string;
  variacaoDescricao: string;
  sku: string | null;
  precoUnitarioCentavos: number;
  quantidade: number;
}

export interface NovoPedido {
  tenantId: string;
  metodoPagamento: MetodoPagamento;
  cliente: ClienteCheckout;
  endereco: EnderecoEntrega;
  chaveIdempotencia: string;
  hashCorpo: string;
  carrinhoResumo: string;
  freteCentavos: number;
  /** Foto do frete escolhido (fatia 8c). Sem ela, null (testes e pedidos antigos). */
  frete?: FreteDoPedido | null;
  itens: ItemNovoPedido[];
}

/** Faltou saldo para estas variações. Lançado dentro da transação: tudo é desfeito. */
export class SemSaldoError extends Error {
  constructor(readonly variacaoIds: string[]) {
    super('Sem saldo para parte dos itens.');
  }
}

export class TransicaoInvalidaError extends Error {
  constructor(
    readonly de: StatusPedido,
    readonly para: StatusPedido,
  ) {
    super(`Transição de pedido inválida: ${de} → ${para}.`);
  }
}

/**
 * Pedido aguardando pagamento sem todas as reservas ativas (não pode virar pago), ou pago sem todas
 * as reservas baixadas (não pode ser cancelado).
 */
export class ReservasInconsistentesError extends Error {
  constructor(readonly pedidoId: string) {
    super('Reservas do pedido não estão no estado esperado.');
  }
}

/**
 * Pedidos (decisão 0006). Os métodos recebem a transação de quem chama (checkout, consumidores),
 * para o pedido, as reservas e o evento irem juntos. As rotas são as do checkout (vitrine); a
 * leitura do painel fica no PedidosPainelService (etapa 4c).
 */
@Injectable()
export class PedidosService {
  constructor(private readonly estoque: EstoqueService) {}

  /**
   * Cria o pedido com as reservas e o evento `pedido.criado`. Reserva em ordem de variação (evita
   * deadlock entre compras simultâneas) e, se faltar saldo, lança SemSaldoError com todas as
   * variações em falta. Itens com a mesma variação devem vir somados.
   */
  async criar(tx: Transacao, dados: NovoPedido, agora = new Date()): Promise<PedidoResposta> {
    if (dados.itens.length === 0) throw new Error('Pedido sem itens.');
    const itens = [...dados.itens].sort((a, b) => a.variacaoId.localeCompare(b.variacaoId));
    if (new Set(itens.map((i) => i.variacaoId)).size !== itens.length) {
      throw new Error('Variação repetida no pedido.');
    }

    const id = randomUUID();
    const expiraEm = new Date(
      agora.getTime() + VALIDADE_RESERVA_MIN[dados.metodoPagamento] * 60_000,
    );
    const subtotalCentavos = itens.reduce((s, i) => s + i.precoUnitarioCentavos * i.quantidade, 0);
    const numero = await this.proximoNumero(tx, dados.tenantId);

    const [pedido] = await tx
      .insert(pedidos)
      .values({
        id,
        tenantId: dados.tenantId,
        numero,
        metodoPagamento: dados.metodoPagamento,
        subtotalCentavos,
        freteCentavos: dados.freteCentavos,
        totalCentavos: subtotalCentavos + dados.freteCentavos,
        clienteEmail: dados.cliente.email,
        clienteNome: dados.cliente.nome,
        clienteCpf: dados.cliente.cpf,
        clienteTelefone: dados.cliente.telefone,
        enderecoEntrega: enderecoEntregaSchema.parse(dados.endereco),
        frete: dados.frete ? freteDoPedidoSchema.parse(dados.frete) : null,
        chaveIdempotencia: dados.chaveIdempotencia,
        hashCorpo: dados.hashCorpo,
        carrinhoResumo: dados.carrinhoResumo,
        expiraEm,
      })
      .returning();

    const linhasItens = await tx
      .insert(pedidoItens)
      .values(
        itens.map((i) => ({
          ...i,
          tenantId: dados.tenantId,
          pedidoId: id,
          totalCentavos: i.precoUnitarioCentavos * i.quantidade,
        })),
      )
      .returning();

    const faltando: string[] = [];
    for (const item of itens) {
      const reserva = await this.estoque.criarReserva(tx, {
        tenantId: dados.tenantId,
        pedidoId: id,
        variacaoId: item.variacaoId,
        quantidade: item.quantidade,
        expiraEm,
      });
      if (!reserva) faltando.push(item.variacaoId);
    }
    if (faltando.length > 0) throw new SemSaldoError(faltando);

    await this.evento(tx, pedido!, 'criado');
    // A cobrança nasce depois, no worker (pedido.criado).
    return paraResposta(pedido!, linhasItens, null, null);
  }

  /** Só devolve o pedido ao carrinho que o criou; para qualquer outro, é como não existir. */
  async buscarDoCarrinho(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
    carrinhoResumo: string,
  ): Promise<PedidoResposta | null> {
    const [pedido] = await tx
      .select()
      .from(pedidos)
      .where(
        and(
          eq(pedidos.tenantId, tenantId),
          eq(pedidos.id, pedidoId),
          eq(pedidos.carrinhoResumo, carrinhoResumo),
        ),
      );
    return pedido ? this.resposta(tx, pedido) : null;
  }

  /** Pedido já criado com esta chave de idempotência na loja, com o hash do corpo original. */
  async buscarPorChave(
    tx: Transacao,
    tenantId: string,
    chaveIdempotencia: string,
  ): Promise<{ hashCorpo: string; pedido: PedidoResposta } | null> {
    const [pedido] = await tx
      .select()
      .from(pedidos)
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.chaveIdempotencia, chaveIdempotencia)));
    if (!pedido) return null;
    return { hashCorpo: pedido.hashCorpo, pedido: await this.resposta(tx, pedido) };
  }

  /**
   * Itens do pedido mais recente deste carrinho que ainda aguarda pagamento (e com a reserva no
   * prazo), ou null. O checkout usa para não criar outro pedido igual se o carrinho não foi limpo.
   */
  async itensDoUltimoAguardando(
    tx: Transacao,
    tenantId: string,
    carrinhoResumo: string,
  ): Promise<{
    pedidoId: string;
    criadoEm: Date;
    itens: { variacaoId: string; quantidade: number }[];
  } | null> {
    const [pedido] = await tx
      .select({ id: pedidos.id, criadoEm: pedidos.createdAt })
      .from(pedidos)
      .where(
        and(
          eq(pedidos.tenantId, tenantId),
          eq(pedidos.carrinhoResumo, carrinhoResumo),
          eq(pedidos.status, 'aguardando_pagamento'),
          gt(pedidos.expiraEm, sql`now()`),
        ),
      )
      .orderBy(desc(pedidos.createdAt))
      .limit(1);
    if (!pedido) return null;
    const itens = await tx
      .select({ variacaoId: pedidoItens.variacaoId, quantidade: pedidoItens.quantidade })
      .from(pedidoItens)
      .where(and(eq(pedidoItens.tenantId, tenantId), eq(pedidoItens.pedidoId, pedido.id)));
    return { pedidoId: pedido.id, criadoEm: pedido.criadoEm, itens };
  }

  /**
   * Cobrança do pedido deste carrinho que o botão de teste pode pagar (fatia 4b). null: o pedido não
   * existe para este carrinho. `{ idExterno: null }`: existe, mas não aguarda pagamento ou a
   * cobrança viva não é do falso, não está pendente com código ou já venceu.
   */
  async cobrancaSimulavel(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
    carrinhoResumo: string,
  ): Promise<{ idExterno: string | null } | null> {
    const [pedido] = await tx
      .select({ status: pedidos.status })
      .from(pedidos)
      .where(
        and(
          eq(pedidos.tenantId, tenantId),
          eq(pedidos.id, pedidoId),
          eq(pedidos.carrinhoResumo, carrinhoResumo),
        ),
      );
    if (!pedido) return null;
    const [pagamento] = await tx
      .select({
        status: pagamentos.status,
        provedor: pagamentos.provedor,
        idExterno: pagamentos.idExterno,
        expiraEm: pagamentos.expiraEm,
      })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.pedidoId, pedidoId),
          eq(pagamentos.status, 'pendente'),
        ),
      )
      .limit(1);
    if (!pagamento?.idExterno || !pagamentoSimulavel(pedido.status, pagamento)) {
      return { idExterno: null };
    }
    return { idExterno: pagamento.idExterno };
  }

  private async resposta(tx: Transacao, pedido: LinhaPedido): Promise<PedidoResposta> {
    const itens = await tx
      .select()
      .from(pedidoItens)
      .where(and(eq(pedidoItens.tenantId, pedido.tenantId), eq(pedidoItens.pedidoId, pedido.id)))
      .orderBy(asc(pedidoItens.variacaoId));
    // Cobrança viva (no máximo uma, pelo índice pagamentos_pedido_vivo_key) ou, sem ela, a mais
    // recente: `cancelado` diz à página que o Pix não pôde ser gerado.
    const [pagamento] = await tx
      .select({
        status: pagamentos.status,
        provedor: pagamentos.provedor,
        idExterno: pagamentos.idExterno,
        pixCopiaCola: pagamentos.pixCopiaCola,
        urlPagamento: pagamentos.urlPagamento,
        expiraEm: pagamentos.expiraEm,
      })
      .from(pagamentos)
      .where(and(eq(pagamentos.tenantId, pedido.tenantId), eq(pagamentos.pedidoId, pedido.id)))
      .orderBy(
        desc(inArray(pagamentos.status, ['pendente', 'aprovado'])),
        desc(pagamentos.createdAt),
      )
      .limit(1);
    return paraResposta(
      pedido,
      itens,
      pagamento
        ? {
            status: statusPagamentoSchema.parse(pagamento.status),
            pixCopiaCola: pagamento.pixCopiaCola,
            expiraEm: pagamento.expiraEm?.toISOString() ?? null,
            // A fatura só aparece enquanto ainda pode ser paga (M2 da revisão da 4a): nunca a de
            // pedido encerrado ou de cobrança cancelada.
            urlPagamento:
              pedido.status === 'aguardando_pagamento' && pagamento.status === 'pendente'
                ? pagamento.urlPagamento
                : null,
            simulavel: pagamentoSimulavel(pedido.status, pagamento),
          }
        : null,
      await envioDoComprador(tx, pedido.tenantId, pedido.id),
    );
  }

  /**
   * Muda o status (único caminho, regras em transicoes-pedido.ts). Trava o pedido, baixa, libera,
   * refaz ou devolve as reservas e grava `pedido.<status>`. Mesmo status de novo devolve false (consumidor
   * repetido); transição proibida lança TransicaoInvalidaError (antes de escrever); pedido
   * inexistente na loja devolve null. Pagamento tardio sem saldo lança SemSaldoError depois de
   * escrever: quem chama desfaz (transação ou savepoint).
   */
  async transicionar(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
    para: StatusPedido,
  ): Promise<boolean | null> {
    const [pedido] = await tx
      .select()
      .from(pedidos)
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)))
      .for('update');
    if (!pedido) return null;
    const de = statusPedidoSchema.parse(pedido.status);
    if (de === para) return false;
    if (!transicaoPermitida(de, para)) throw new TransicaoInvalidaError(de, para);

    const efeito = efeitoNasReservas(de, para);
    if (efeito === 'reservar_e_baixar') {
      await this.reservarEBaixar(tx, pedido);
    } else if (efeito === 'devolver') {
      await this.devolverAoEstoque(tx, pedido);
    } else if (efeito) {
      const reservas = await this.estoque.reservasDoPedido(tx, tenantId, pedidoId);
      let mudaram = 0;
      for (const reserva of reservas) {
        const mudou =
          efeito === 'baixar'
            ? await this.estoque.baixar(tx, reserva.id)
            : await this.estoque.liberar(tx, reserva.id);
        if (mudou) mudaram++;
      }
      // Pago exige baixar todas as reservas: uma reserva já encerrada fora daqui seria venda
      // sem saldo. A exceção desfaz a transação inteira.
      if (efeito === 'baixar' && (reservas.length === 0 || mudaram !== reservas.length)) {
        throw new ReservasInconsistentesError(pedidoId);
      }
    }

    const [atualizado] = await tx
      .update(pedidos)
      .set({
        status: para,
        // O cancelamento de um pedido pago guarda a data do pagamento.
        ...(para === 'pago' ? { pagoEm: sql`now()` } : {}),
        encerradoEm: para === 'expirado' || para === 'cancelado' ? sql`now()` : null,
      })
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)))
      .returning();
    await this.evento(tx, atualizado!, para);
    return true;
  }

  /**
   * Pagamento tardio (fatia 5): as reservas do pedido expirado já foram liberadas. Reserva de novo
   * cada item, em ordem de variação (a mesma trava da criação), e baixa na hora. Faltou saldo:
   * SemSaldoError com as variações em falta (as reservas feitas até ali são desfeitas por quem chama).
   */
  private async reservarEBaixar(tx: Transacao, pedido: LinhaPedido): Promise<void> {
    const itens = await tx
      .select({ variacaoId: pedidoItens.variacaoId, quantidade: pedidoItens.quantidade })
      .from(pedidoItens)
      .where(and(eq(pedidoItens.tenantId, pedido.tenantId), eq(pedidoItens.pedidoId, pedido.id)))
      .orderBy(asc(pedidoItens.variacaoId));
    if (itens.length === 0) throw new ReservasInconsistentesError(pedido.id);

    // A reserva nasce e é baixada na mesma transação: o prazo só cumpre o NOT NULL.
    const expiraEm = new Date();
    const novas: string[] = [];
    const faltando: string[] = [];
    for (const item of itens) {
      const reserva = await this.estoque.criarReserva(tx, {
        tenantId: pedido.tenantId,
        pedidoId: pedido.id,
        variacaoId: item.variacaoId,
        quantidade: item.quantidade,
        expiraEm,
      });
      if (reserva) novas.push(reserva.id);
      else faltando.push(item.variacaoId);
    }
    if (faltando.length > 0) throw new SemSaldoError(faltando);
    for (const id of novas) {
      if (!(await this.estoque.baixar(tx, id))) throw new ReservasInconsistentesError(pedido.id);
    }
  }

  /**
   * Pedido pago cancelado (etapa 5, fatia 9a): cada item volta ao disponível, em ordem de variação.
   * Só as reservas `baixada`: o pagamento tardio deixa ao lado uma `liberada`, que já voltou. Se elas
   * não cobrem exatamente os itens, ReservasInconsistentesError desfaz tudo.
   */
  private async devolverAoEstoque(tx: Transacao, pedido: LinhaPedido): Promise<void> {
    const itens = await tx
      .select({ variacaoId: pedidoItens.variacaoId, quantidade: pedidoItens.quantidade })
      .from(pedidoItens)
      .where(and(eq(pedidoItens.tenantId, pedido.tenantId), eq(pedidoItens.pedidoId, pedido.id)));
    const baixadas = (await this.estoque.reservasDoPedido(tx, pedido.tenantId, pedido.id)).filter(
      (r) => r.status === 'baixada',
    );
    const porVariacao = new Map(baixadas.map((r) => [r.variacaoId, r.quantidade]));
    if (
      itens.length === 0 ||
      baixadas.length !== itens.length ||
      itens.some((i) => porVariacao.get(i.variacaoId) !== i.quantidade)
    ) {
      throw new ReservasInconsistentesError(pedido.id);
    }
    for (const reserva of baixadas) {
      if (!(await this.estoque.devolver(tx, pedido.tenantId, reserva.id))) {
        throw new ReservasInconsistentesError(pedido.id);
      }
    }
  }

  /** Próximo número da loja. A linha do contador fica travada até o fim da transação. */
  private async proximoNumero(tx: Transacao, tenantId: string): Promise<number> {
    const [linha] = await tx
      .insert(pedidosNumeracao)
      .values({ tenantId, ultimoNumero: 1 })
      .onConflictDoUpdate({
        target: pedidosNumeracao.tenantId,
        set: { ultimoNumero: sql`${pedidosNumeracao.ultimoNumero} + 1` },
      })
      .returning();
    return linha!.ultimoNumero;
  }

  /** Sem dado pessoal no evento: só ids, número, status e valores. */
  private evento(tx: Transacao, pedido: LinhaPedido, fato: 'criado' | StatusPedido) {
    return gravarEventoOutbox(tx, {
      tenantId: pedido.tenantId,
      tipo: `pedido.${fato}`,
      agregadoId: pedido.id,
      dados: {
        pedidoId: pedido.id,
        numero: pedido.numero,
        status: pedido.status,
        metodoPagamento: pedido.metodoPagamento,
        totalCentavos: pedido.totalCentavos,
      },
      chaveIdempotencia: `pedido.${fato}:${pedido.id}`,
    });
  }
}

/**
 * O botão de teste da loja (fatia 4b) só aparece para a cobrança do provedor falso que ainda pode
 * ser paga: pedido aguardando, cobrança pendente, já criada no provedor (Pix ou cartão) e no prazo. A rota de simulação confere
 * as mesmas condições de novo.
 */
export function pagamentoSimulavel(
  statusPedido: string,
  pagamento: {
    status: string;
    provedor: string;
    idExterno: string | null;
    expiraEm: Date | null;
  },
  agora = Date.now(),
): boolean {
  return (
    statusPedido === 'aguardando_pagamento' &&
    pagamento.provedor === 'falso' &&
    pagamento.status === 'pendente' &&
    pagamento.idExterno !== null &&
    pagamento.expiraEm !== null &&
    pagamento.expiraEm.getTime() > agora
  );
}

function paraResposta(
  pedido: LinhaPedido,
  itens: LinhaItem[],
  pagamento: PagamentoPedido | null,
  envio: EnvioComprador | null,
): PedidoResposta {
  return {
    id: pedido.id,
    numero: pedido.numero,
    status: statusPedidoSchema.parse(pedido.status),
    metodoPagamento: metodoPagamentoSchema.parse(pedido.metodoPagamento),
    itens: itens.map((i) => ({
      variacaoId: i.variacaoId,
      produtoNome: i.produtoNome,
      variacaoDescricao: i.variacaoDescricao,
      sku: i.sku,
      precoUnitarioCentavos: i.precoUnitarioCentavos,
      quantidade: i.quantidade,
      totalCentavos: i.totalCentavos,
    })),
    subtotalCentavos: pedido.subtotalCentavos,
    freteCentavos: pedido.freteCentavos,
    totalCentavos: pedido.totalCentavos,
    expiraEm: pedido.expiraEm.toISOString(),
    criadoEm: pedido.createdAt.toISOString(),
    pagamento,
    envio,
  };
}
