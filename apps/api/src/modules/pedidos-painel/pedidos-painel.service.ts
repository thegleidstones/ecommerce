import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  type CancelamentoPedidoPainel,
  type CompraEnvioEntrada,
  type EnvioPainel,
  emailProblemaSchema,
  enderecoEntregaSchema,
  estadoContestacaoSchema,
  estadoEnvioSchema,
  estadoEstornoSchema,
  FUSO_PEDIDOS_PAINEL,
  mascararCpf,
  metodoPagamentoSchema,
  motivoDivergenciaSchema,
  statusPagamentoSchema,
  statusPedidoSchema,
  type ListaPedidosPainelResposta,
  type ListarPedidosConsulta,
  type PagamentoPainel,
  type PedidoDetalhePainel,
  lojistaPode,
  type OpcaoFrete,
} from '@ecommerce/contratos';
import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import {
  emailsPedido,
  pagamentos,
  pedidoItens,
  pedidos,
  variacoes,
} from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { CotacaoFreteService, FreteIndisponivelError } from '../frete/cotacao-frete.service.js';
import { conflitoEnvio } from '../frete/envios.js';
import {
  EnviosService,
  type ImpedimentoDoEnvio,
  servicoGeraEtiqueta,
} from '../frete/envios.service.js';
import { ErroProvedorFrete, type OpcaoCotada } from '../frete/provedor-frete.js';
import { EstornoPagamentoService } from '../pagamentos/estorno-pagamento.service.js';
import { impedimentoCancelamento, pagamentoDoPedido } from './cancelamento-pedido.js';

const instante = (valor: Date | string) => new Date(valor).toISOString();

/**
 * Tetos por loja na janela dos limites (15 min): a cotação nova e a URL de impressão chamam o
 * provedor de frete na hora, com a cota da loja.
 */
const MAX_OPCOES_ENVIO_POR_LOJA = 120;
const MAX_IMPRESSOES_POR_LOJA = 300;

const freteIndisponivel = () =>
  new ServiceUnavailableException({
    mensagem: 'O provedor de frete não respondeu. Tente de novo em instantes.',
    motivo: 'frete_indisponivel',
  });

/**
 * Pagamentos com dinheiro a devolver (etapa 5, fatia 5a): divergente sem estorno concluído. O mesmo
 * predicado do índice parcial pagamentos_a_devolver_idx.
 */
const A_DEVOLVER = sql`exists (select 1 from pagamentos g
  where g.tenant_id = p.tenant_id and g.pedido_id = p.id
    and g.divergencia is not null and g.estorno_estado is distinct from 'concluido')`;

/** Pagamento com contestação (chargeback) aberta (etapa 5, fatia 6b). */
const CONTESTACAO_ABERTA = sql`exists (select 1 from pagamentos g
  where g.tenant_id = p.tenant_id and g.pedido_id = p.id and g.contestacao = 'aberta')`;

/** Pagamento estornado por fora do painel, na conta do provedor (fatia 6b). */
const ESTORNADO_FORA = sql`exists (select 1 from pagamentos g
  where g.tenant_id = p.tenant_id and g.pedido_id = p.id and g.estornado_fora_em is not null)`;

/**
 * Problema no pagamento visto pela conciliação (fatia 6b): contestação aberta ou estorno por fora.
 * O mesmo predicado do índice parcial pagamentos_conciliacao_aviso_idx.
 */
const PROBLEMA_PAGAMENTO = sql`exists (select 1 from pagamentos g
  where g.tenant_id = p.tenant_id and g.pedido_id = p.id
    and (g.contestacao = 'aberta' or g.estornado_fora_em is not null))`;

/** Estado do envio vigente ou, sem ele, do último cancelado (como EnviosService.doPedido). */
const ENVIO_ESTADO = sql`(select e.estado from envios e
  where e.tenant_id = p.tenant_id and e.pedido_id = p.id
  order by (e.estado <> 'cancelado') desc, e.created_at desc limit 1)`;

/**
 * Falta enviar (etapa 5, fatia 8e): pago, sem pagamento estornado nem contestação aberta (o mesmo
 * critério de EnviosService.pendenciaPagamento) e sem envio já postado.
 */
const A_ENVIAR = sql`(p.status = 'pago'
  and not exists (select 1 from pagamentos g
    where g.tenant_id = p.tenant_id and g.pedido_id = p.id
      and (g.contestacao = 'aberta' or (g.divergencia is null and g.status = 'estornado')))
  and not exists (select 1 from envios e
    where e.tenant_id = p.tenant_id and e.pedido_id = p.id
      and e.estado in ('postado', 'entregue', 'nao_entregue')))`;

/** Colunas do pagamento que saem no painel: nada de pix_copia_cola ou chave de idempotência. */
const COLUNAS_PAGAMENTO = {
  id: pagamentos.id,
  status: pagamentos.status,
  provedor: pagamentos.provedor,
  idExterno: pagamentos.idExterno,
  metodo: pagamentos.metodo,
  valorCentavos: pagamentos.valorCentavos,
  expiraEm: pagamentos.expiraEm,
  atualizadoEm: pagamentos.updatedAt,
  divergencia: pagamentos.divergencia,
  valorRecebidoCentavos: pagamentos.valorRecebidoCentavos,
  estornoEstado: pagamentos.estornoEstado,
  estornoSolicitadoEm: pagamentos.estornoSolicitadoEm,
  estornoErroCodigo: pagamentos.estornoErroCodigo,
  estornadoForaEm: pagamentos.estornadoForaEm,
  contestacao: pagamentos.contestacao,
  contestacaoEm: pagamentos.contestacaoEm,
};

interface LinhaPagamento {
  id: string;
  status: string;
  provedor: string;
  idExterno: string | null;
  metodo: string;
  valorCentavos: number;
  expiraEm: Date | null;
  atualizadoEm: Date;
  divergencia: string | null;
  valorRecebidoCentavos: number | null;
  estornoEstado: string | null;
  estornoSolicitadoEm: Date | null;
  estornoErroCodigo: string | null;
  estornadoForaEm: Date | null;
  contestacao: string | null;
  contestacaoEm: Date | null;
}

/**
 * Pedidos no painel do lojista (etapa 4c, fatia 1; decisão 0007). Leitura e o estorno de
 * divergentes (etapa 5, fatia 5a). Toda consulta leva o `tenant_id` explícito além da RLS. O CPF
 * sai mascarado; código Pix e id externo não saem.
 */
@Injectable()
export class PedidosPainelService {
  private readonly logger = new Logger(PedidosPainelService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly estornos: EstornoPagamentoService,
    private readonly envios: EnviosService,
    private readonly cotacoes: CotacaoFreteService,
    private readonly limites: LimitesService,
  ) {}

  async listar(consulta: ListarPedidosConsulta): Promise<ListaPedidosPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const filtros = [sql`p.tenant_id = ${tenantId}`];
    if (consulta.status) filtros.push(sql`p.status = ${consulta.status}`);
    if (consulta.numero) filtros.push(sql`p.numero = ${consulta.numero}`);
    if (consulta.aDevolver === true) filtros.push(A_DEVOLVER);
    if (consulta.aDevolver === false) filtros.push(sql`not ${A_DEVOLVER}`);
    if (consulta.problemaPagamento === true) filtros.push(PROBLEMA_PAGAMENTO);
    if (consulta.problemaPagamento === false) filtros.push(sql`not ${PROBLEMA_PAGAMENTO}`);
    if (consulta.contestacaoAberta === true) filtros.push(CONTESTACAO_ABERTA);
    if (consulta.contestacaoAberta === false) filtros.push(sql`not ${CONTESTACAO_ABERTA}`);
    if (consulta.aEnviar === true) filtros.push(A_ENVIAR);
    if (consulta.aEnviar === false) filtros.push(sql`not ${A_ENVIAR}`);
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
            a_devolver: boolean;
            contestacao_aberta: boolean;
            estornado_fora: boolean;
            envio_estado: string | null;
            total: number;
          }>(sql`
          select p.id, p.numero, p.status, p.metodo_pagamento, p.total_centavos, p.cliente_nome,
                 p.created_at, p.pago_em,
                 (select coalesce(sum(i.quantidade), 0)::int from pedido_itens i
                   where i.tenant_id = p.tenant_id and i.pedido_id = p.id) as quantidade_itens,
                 ${A_DEVOLVER} as a_devolver,
                 ${CONTESTACAO_ABERTA} as contestacao_aberta,
                 ${ESTORNADO_FORA} as estornado_fora,
                 ${ENVIO_ESTADO} as envio_estado,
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
        aDevolver: l.a_devolver,
        contestacaoAberta: l.contestacao_aberta,
        estornadoFora: l.estornado_fora,
        envioEstado: l.envio_estado ? estadoEnvioSchema.parse(l.envio_estado) : null,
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
      // Só as colunas usadas: nada de pix_copia_cola ou chave de idempotência (o id externo e o
      // provedor só decidem se é estornável; não saem).
      const cobrancas = await tx
        .select(COLUNAS_PAGAMENTO)
        .from(pagamentos)
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.pedidoId, id)))
        .orderBy(desc(pagamentos.createdAt));
      const envio = await this.envios.doPedido(tx, tenantId, id);
      const pendencia = await this.envios.pendenciaPagamento(tx, tenantId, id);
      const impedimentoEnvio = await this.envios.impedeCancelarPedido(tx, tenantId, id);
      // Um e-mail do pedido com problema basta; a reclamação vem antes, depois o aviso mais recente.
      const [email] = await tx
        .select({ problema: emailsPedido.entrega })
        .from(emailsPedido)
        .where(
          and(
            eq(emailsPedido.tenantId, tenantId),
            eq(emailsPedido.pedidoId, id),
            isNotNull(emailsPedido.entrega),
          ),
        )
        .orderBy(desc(sql`${emailsPedido.entrega} = 'reclamado'`), desc(emailsPedido.entregaEm))
        .limit(1);
      return {
        pedido,
        itens,
        cobrancas,
        envio,
        pendencia,
        impedimentoEnvio,
        emailProblema: email?.problema ?? null,
      };
    });
    if (!detalhe) throw new NotFoundException();
    const { pedido, itens, cobrancas, envio, pendencia, impedimentoEnvio, emailProblema } = detalhe;
    const pagamentosPainel = await this.paraPagamentosPainel(tenantId, cobrancas);
    const ator = this.contexto.atual()?.ator;
    const podeGerirEnvio =
      ator?.tipo === 'lojista' &&
      lojistaPode(ator.papel, 'envios.gerir') &&
      pedido.status === 'pago' &&
      !pendencia &&
      Boolean((await this.envios.operacoes(tenantId))?.etiquetas);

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
      aDevolver: pagamentosPainel.some(
        (g) => g.divergencia !== null && g.estorno?.estado !== 'concluido',
      ),
      contestacaoAberta: pagamentosPainel.some((g) => g.contestacao === 'aberta'),
      estornadoFora: pagamentosPainel.some((g) => g.estornadoForaEm !== null),
      envioEstado: envio?.estado ?? null,
      pagamentos: pagamentosPainel,
      cliente: {
        nome: pedido.clienteNome,
        email: pedido.clienteEmail,
        emailProblema: emailProblemaSchema.nullable().parse(emailProblema),
        telefone: pedido.clienteTelefone,
        cpfMascarado: mascararCpf(pedido.clienteCpf),
      },
      enderecoEntrega: enderecoEntregaSchema.parse(pedido.enderecoEntrega),
      expiraEm: pedido.expiraEm.toISOString(),
      encerradoEm: pedido.encerradoEm?.toISOString() ?? null,
      envio,
      podeGerirEnvio,
      cancelamento: await this.cancelamento(tenantId, pedido.status, impedimentoEnvio, cobrancas),
    };
  }

  /** Se o pedido pode ser cancelado (etapa 5, fatia 9a). O provedor só é conferido se o resto passa. */
  private async cancelamento(
    tenantId: string,
    statusPedido: string,
    envio: ImpedimentoDoEnvio | null,
    cobrancas: LinhaPagamento[],
  ): Promise<CancelamentoPedidoPainel> {
    const pagamento = pagamentoDoPedido(cobrancas);
    const motivo = impedimentoCancelamento({ statusPedido, envio, pagamento });
    if (motivo) return { permitido: false, motivo };
    if (
      pagamento?.status === 'aprovado' &&
      !(await this.estornos.provedorDisponivel(tenantId, pagamento.provedor))
    ) {
      return { permitido: false, motivo: 'pagamento_indisponivel' };
    }
    return { permitido: true, motivo: null };
  }

  /**
   * Cotação nova com os itens do pedido (etapa 5, fatia 8d), para escolher o serviço da etiqueta.
   * Teto por loja (429); 409 `frete_indisponivel` sem frete ativo; 503 com o provedor fora do ar.
   * Só os serviços que geram etiqueta (com volumes, até o teto): sem eles a compra recusa (`servico_indisponivel`). Os volumes não
   * saem daqui: só os campos do contrato.
   */
  async opcoesEnvio(pedidoId: string): Promise<OpcaoFrete[]> {
    const opcoes = await this.cotarComTeto(pedidoId);
    return opcoes
      .filter(servicoGeraEtiqueta)
      .map(({ id, nome, transportadora, prazoDias, valorCentavos }) => ({
        id,
        nome,
        transportadora,
        prazoDias,
        valorCentavos,
      }));
  }

  /** Pede a compra das etiquetas (202) e devolve o envio `solicitado`. */
  async comprarEnvio(pedidoId: string, entrada: CompraEnvioEntrada): Promise<EnvioPainel> {
    // A cotação nova da compra conta no mesmo teto das opções (serviço inexistente não grava nada).
    await this.envios.solicitar(pedidoId, entrada, () => this.cotarComTeto(pedidoId));
    return this.envioAtual(pedidoId);
  }

  /** Pede o cancelamento das etiquetas (202) e devolve o envio `cancelamento_solicitado`. */
  async cancelarEnvio(pedidoId: string): Promise<EnvioPainel> {
    await this.envios.cancelar(pedidoId);
    return this.envioAtual(pedidoId);
  }

  /** URL de impressão pedida na hora (não guardada). Teto por loja; provedor fora: 503. */
  async imprimirEnvio(pedidoId: string): Promise<{ url: string }> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    await this.limites
      .daLoja(tenantId)
      .porValor('envio-impressao', tenantId, MAX_IMPRESSOES_POR_LOJA);
    try {
      return { url: await this.envios.urlImpressao(pedidoId) };
    } catch (erro) {
      if (!(erro instanceof ErroProvedorFrete)) throw erro;
      this.logger.warn({ codigo: erro.codigo }, 'impressão da etiqueta falhou');
      throw freteIndisponivel();
    }
  }

  private async envioAtual(pedidoId: string): Promise<EnvioPainel> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const envio = await this.banco.transacao((tx) => this.envios.doPedido(tx, tenantId, pedidoId));
    if (!envio) throw new NotFoundException();
    return envio;
  }

  /**
   * Cotação com os itens do pedido (medidas relidas das variações) para o CEP de entrega. Só as
   * opções reais: a contingência não gera etiqueta.
   */
  private async cotarComTeto(pedidoId: string): Promise<OpcaoCotada[]> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    await this.limites
      .daLoja(tenantId)
      .porValor('envio-opcoes', tenantId, MAX_OPCOES_ENVIO_POR_LOJA);
    return this.cotarParaPedido(pedidoId);
  }

  private async cotarParaPedido(pedidoId: string): Promise<OpcaoCotada[]> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [pedido] = await this.banco.transacao((tx) =>
      tx
        .select({ endereco: pedidos.enderecoEntrega })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId))),
    );
    if (!pedido) throw new NotFoundException();
    const cep = enderecoEntregaSchema.parse(pedido.endereco).cep;
    let cotacao;
    try {
      cotacao = await this.cotacoes.cotar(cep, (tx) =>
        tx
          .select({
            variacaoId: pedidoItens.variacaoId,
            quantidade: pedidoItens.quantidade,
            precoUnitarioCentavos: pedidoItens.precoUnitarioCentavos,
            pesoG: variacoes.pesoG,
            alturaMm: variacoes.alturaMm,
            larguraMm: variacoes.larguraMm,
            comprimentoMm: variacoes.comprimentoMm,
          })
          .from(pedidoItens)
          .innerJoin(
            variacoes,
            and(
              eq(variacoes.tenantId, pedidoItens.tenantId),
              eq(variacoes.id, pedidoItens.variacaoId),
            ),
          )
          .where(and(eq(pedidoItens.tenantId, tenantId), eq(pedidoItens.pedidoId, pedidoId))),
      );
    } catch (erro) {
      if (!(erro instanceof FreteIndisponivelError)) throw erro;
      throw freteIndisponivel();
    }
    if (!cotacao) throw conflitoEnvio('frete_indisponivel');
    const reais = cotacao.opcoes.filter((o) => !o.contingencia);
    // Só a contingência: o provedor está fora do ar.
    if (cotacao.opcoes.length > 0 && reais.length === 0) throw freteIndisponivel();
    return reais.map(({ contingencia: _, ...opcao }) => opcao);
  }

  /**
   * Pede o estorno de um pagamento divergente do pedido (etapa 5, fatia 5a) e devolve o pagamento
   * atualizado (estorno `solicitado`). 404 se o pagamento não é do pedido na loja; 409 com o motivo.
   */
  async estornar(pedidoId: string, pagamentoId: string): Promise<PagamentoPainel> {
    await this.estornos.solicitar(pedidoId, pagamentoId);
    const tenantId = this.contexto.tenantIdObrigatorio();
    const linhas = await this.banco.transacao((tx) =>
      tx
        .select(COLUNAS_PAGAMENTO)
        .from(pagamentos)
        .where(
          and(
            eq(pagamentos.tenantId, tenantId),
            eq(pagamentos.pedidoId, pedidoId),
            eq(pagamentos.id, pagamentoId),
          ),
        ),
    );
    const [pagamento] = await this.paraPagamentosPainel(tenantId, linhas);
    if (!pagamento) throw new NotFoundException();
    return pagamento;
  }

  /**
   * Pagamentos como o painel os vê. `estornavel` confere o estado e, só para os divergentes, se o
   * provedor do pagamento ainda pode ser montado na loja (uma leitura por provedor).
   */
  private async paraPagamentosPainel(
    tenantId: string,
    linhas: LinhaPagamento[],
  ): Promise<PagamentoPainel[]> {
    const disponivel = new Map<string, boolean>();
    for (const linha of linhas) {
      if (!EstornoPagamentoService.estadoEstornavel(linha) || disponivel.has(linha.provedor)) {
        continue;
      }
      disponivel.set(
        linha.provedor,
        await this.estornos.provedorDisponivel(tenantId, linha.provedor),
      );
    }
    return linhas.map((c) => ({
      id: c.id,
      status: statusPagamentoSchema.parse(c.status),
      metodo: metodoPagamentoSchema.parse(c.metodo),
      valorCentavos: c.valorCentavos,
      expiraEm: c.expiraEm?.toISOString() ?? null,
      atualizadoEm: c.atualizadoEm.toISOString(),
      divergencia: c.divergencia ? motivoDivergenciaSchema.parse(c.divergencia) : null,
      valorRecebidoCentavos: c.divergencia ? c.valorRecebidoCentavos : null,
      estorno:
        c.estornoEstado && c.estornoSolicitadoEm
          ? {
              estado: estadoEstornoSchema.parse(c.estornoEstado),
              solicitadoEm: c.estornoSolicitadoEm.toISOString(),
              erroCodigo: c.estornoErroCodigo,
            }
          : null,
      estornavel:
        EstornoPagamentoService.estadoEstornavel(c) && disponivel.get(c.provedor) === true,
      estornadoForaEm: c.estornadoForaEm?.toISOString() ?? null,
      contestacao: c.contestacao ? estadoContestacaoSchema.parse(c.contestacao) : null,
      contestacaoEm: c.contestacao ? (c.contestacaoEm?.toISOString() ?? null) : null,
    }));
  }
}
