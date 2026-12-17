import { Injectable, NotFoundException } from '@nestjs/common';
import {
  enderecoEntregaSchema,
  FUSO_PEDIDOS_PAINEL,
  mascararCpf,
  metodoPagamentoSchema,
  statusPagamentoSchema,
  statusPedidoSchema,
  type ListaPedidosPainelResposta,
  type ListarPedidosConsulta,
  type PedidoDetalhePainel,
} from '@ecommerce/contratos';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { pagamentos, pedidoItens, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';

const instante = (valor: Date | string) => new Date(valor).toISOString();

/**
 * Pedidos no painel do lojista (etapa 4c, fatia 1; decisão 0007). Só leitura. Toda consulta leva
 * o `tenant_id` explícito além da RLS. O CPF sai mascarado; código Pix e id externo não saem.
 */
@Injectable()
export class PedidosPainelService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async listar(consulta: ListarPedidosConsulta): Promise<ListaPedidosPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const filtros = [sql`p.tenant_id = ${tenantId}`];
    if (consulta.status) filtros.push(sql`p.status = ${consulta.status}`);
    if (consulta.numero) filtros.push(sql`p.numero = ${consulta.numero}`);
    // Dias inteiros no fuso da plataforma: `de` 00:00 até o fim de `ate`.
    if (consulta.de) {
      filtros.push(
        sql`p.created_at >= (${consulta.de}::date)::timestamp at time zone ${FUSO_PEDIDOS_PAINEL}`,
      );
    }
    if (consulta.ate) {
      filtros.push(
        sql`p.created_at < (${consulta.ate}::date + 1)::timestamp at time zone ${FUSO_PEDIDOS_PAINEL}`,
      );
    }
    const deslocamento = (consulta.pagina - 1) * consulta.porPagina;

    const linhas = await this.banco.transacao(
      async (tx) =>
        (
          await tx.execute<{
            id: string;
            numero: number;
            status: string;
            metodo_pagamento: string;
            total_centavos: number;
            quantidade_itens: number;
            cliente_nome: string;
            created_at: Date | string;
            pago_em: Date | string | null;
            total: number;
          }>(sql`
          select p.id, p.numero, p.status, p.metodo_pagamento, p.total_centavos, p.cliente_nome,
                 p.created_at, p.pago_em,
                 (select coalesce(sum(i.quantidade), 0)::int from pedido_itens i
                   where i.tenant_id = p.tenant_id and i.pedido_id = p.id) as quantidade_itens,
                 (count(*) over ())::int as total
          from pedidos p
          where ${sql.join(filtros, sql` and `)}
          order by p.created_at desc, p.numero desc
          limit ${consulta.porPagina} offset ${deslocamento}`)
        ).rows,
    );

    return {
      itens: linhas.map((l) => ({
        id: l.id,
        numero: l.numero,
        status: statusPedidoSchema.parse(l.status),
        metodoPagamento: metodoPagamentoSchema.parse(l.metodo_pagamento),
        totalCentavos: l.total_centavos,
        quantidadeItens: l.quantidade_itens,
        clienteNome: l.cliente_nome,
        criadoEm: instante(l.created_at),
        pagoEm: l.pago_em ? instante(l.pago_em) : null,
      })),
      total: linhas[0]?.total ?? 0,
      pagina: consulta.pagina,
      porPagina: consulta.porPagina,
    };
  }

  /** Pedido da loja com itens e cobranças. De outra loja ou inexistente: 404. */
  async obter(id: string): Promise<PedidoDetalhePainel> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const detalhe = await this.banco.transacao(async (tx) => {
      // Só as colunas usadas: hash, chave de idempotência e carrinho nunca entram aqui. O CPF entra
      // só para ser mascarado logo abaixo.
      const [pedido] = await tx
        .select({
          id: pedidos.id,
          numero: pedidos.numero,
          status: pedidos.status,
          metodoPagamento: pedidos.metodoPagamento,
          subtotalCentavos: pedidos.subtotalCentavos,
          freteCentavos: pedidos.freteCentavos,
          totalCentavos: pedidos.totalCentavos,
          clienteEmail: pedidos.clienteEmail,
          clienteNome: pedidos.clienteNome,
          clienteCpf: pedidos.clienteCpf,
          clienteTelefone: pedidos.clienteTelefone,
          enderecoEntrega: pedidos.enderecoEntrega,
          expiraEm: pedidos.expiraEm,
          pagoEm: pedidos.pagoEm,
          encerradoEm: pedidos.encerradoEm,
          createdAt: pedidos.createdAt,
        })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, id)));
      if (!pedido) return null;
      const itens = await tx
        .select()
        .from(pedidoItens)
        .where(and(eq(pedidoItens.tenantId, tenantId), eq(pedidoItens.pedidoId, id)))
        .orderBy(asc(pedidoItens.produtoNome), asc(pedidoItens.variacaoDescricao));
      // Só as colunas que saem: nada de pix_copia_cola, id_externo ou chave de idempotência.
      const cobrancas = await tx
        .select({
          status: pagamentos.status,
          metodo: pagamentos.metodo,
          valorCentavos: pagamentos.valorCentavos,
          expiraEm: pagamentos.expiraEm,
          atualizadoEm: pagamentos.updatedAt,
        })
        .from(pagamentos)
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.pedidoId, id)))
        .orderBy(desc(pagamentos.createdAt));
      return { pedido, itens, cobrancas };
    });
    if (!detalhe) throw new NotFoundException();
    const { pedido, itens, cobrancas } = detalhe;

    return {
      id: pedido.id,
      numero: pedido.numero,
      status: statusPedidoSchema.parse(pedido.status),
      metodoPagamento: metodoPagamentoSchema.parse(pedido.metodoPagamento),
      totalCentavos: pedido.totalCentavos,
      quantidadeItens: itens.reduce((soma, i) => soma + i.quantidade, 0),
      clienteNome: pedido.clienteNome,
      criadoEm: pedido.createdAt.toISOString(),
      pagoEm: pedido.pagoEm?.toISOString() ?? null,
      subtotalCentavos: pedido.subtotalCentavos,
      freteCentavos: pedido.freteCentavos,
      itens: itens.map((i) => ({
        variacaoId: i.variacaoId,
        produtoNome: i.produtoNome,
        variacaoDescricao: i.variacaoDescricao,
        sku: i.sku,
        precoUnitarioCentavos: i.precoUnitarioCentavos,
        quantidade: i.quantidade,
        totalCentavos: i.totalCentavos,
      })),
      pagamentos: cobrancas.map((c) => ({
        status: statusPagamentoSchema.parse(c.status),
        metodo: metodoPagamentoSchema.parse(c.metodo),
        valorCentavos: c.valorCentavos,
        expiraEm: c.expiraEm?.toISOString() ?? null,
        atualizadoEm: c.atualizadoEm.toISOString(),
      })),
      cliente: {
        nome: pedido.clienteNome,
        email: pedido.clienteEmail,
        telefone: pedido.clienteTelefone,
        cpfMascarado: mascararCpf(pedido.clienteCpf),
      },
      enderecoEntrega: enderecoEntregaSchema.parse(pedido.enderecoEntrega),
      expiraEm: pedido.expiraEm.toISOString(),
      encerradoEm: pedido.encerradoEm?.toISOString() ?? null,
    };
  }
}
