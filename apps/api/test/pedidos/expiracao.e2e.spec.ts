import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { VALIDADE_RESERVA_MIN } from '@ecommerce/contratos';
import { Queue, UnrecoverableError } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao, type Configuracao } from '../../src/config/configuracao.js';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import {
  estoqueSaldos,
  pagamentos,
  produtos,
  variacoes,
} from '../../src/infra/banco/schema/index.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao, type Transacao } from '../../src/infra/banco/transacao.js';
import { VarredorPedidos } from '../../src/infra/banco/varredor-pedidos.service.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import {
  FILA_TAREFAS,
  NOME_FILA_TAREFAS,
  TAREFA_EXPIRAR_PEDIDO,
  TAREFA_VARRER_EXPIRADOS,
} from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { EstoqueService } from '../../src/modules/catalogo/estoque.service.js';
import { chaveCobranca } from '../../src/modules/pagamentos/chave-cobranca.js';
import { ConfirmacaoPagamentoService } from '../../src/modules/pagamentos/confirmacao-pagamento.service.js';
import { ExpiracaoPedidosService } from '../../src/modules/pagamentos/expiracao-pedidos.service.js';
import { ProvedorPagamentoFalso } from '../../src/modules/pagamentos/provedor-pagamento-falso.js';
import {
  ErroProvedorPagamento,
  type ProvedorPagamento,
} from '../../src/modules/pagamentos/provedor-pagamento.js';
import { EstornoPagamentoService } from '../../src/modules/pagamentos/estorno-pagamento.service.js';
import { idJobExpirar, TarefasExpiracao } from '../../src/modules/pagamentos/tarefas-expiracao.js';
import { type NovoPedido, PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { naLoja } from '../apoio/banco.js';
import { resolvedorCom } from '../apoio/pagamentos.js';

// Expiração das reservas, reconsulta e pagamento tardio (etapa 4b, fatia 5; decisão 0006).
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;
const PRECO = 5000;
const FRETE = 1500;

let poolApp: pg.Pool;
let contexto: ContextoRequisicao;
let banco: BancoLoja;
let pedidosService: PedidosService;
let provedor: ProvedorPagamentoFalso;
let confirmacao: ConfirmacaoPagamentoService;
let expiracao: ExpiracaoPedidosService;
let varredor: VarredorPedidos;

beforeAll(() => {
  poolApp = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 8 });
  contexto = new ContextoRequisicao();
  banco = new BancoLoja(poolApp, contexto);
  pedidosService = new PedidosService(new EstoqueService(banco, contexto));
  provedor = new ProvedorPagamentoFalso(banco, contexto, { CHAVE_HMAC: process.env.CHAVE_HMAC });
  confirmacao = new ConfirmacaoPagamentoService(
    banco,
    pedidosService,
    resolvedorCom(provedor),
    contexto,
  );
  expiracao = new ExpiracaoPedidosService(
    banco,
    contexto,
    pedidosService,
    confirmacao,
    resolvedorCom(provedor),
  );
  varredor = new VarredorPedidos(poolApp);
});
afterAll(() => poolApp.end());

const naLojaTx = <T>(tenantId: string, fn: (tx: Transacao) => Promise<T>) =>
  executarTransacao(poolApp, tenantId, fn);

/** Roda como um job da loja (contexto com a loja, ator sistema). */
const comoJob = <T>(tenantId: string, fn: () => Promise<T>) =>
  executarJobDaLoja(contexto, { tenantId }, null, fn);

async function variacaoComSaldo(tenantId: string, saldo: number) {
  return naLojaTx(tenantId, async (tx) => {
    const sufixo = randomUUID().slice(0, 8);
    const [produto] = await tx
      .insert(produtos)
      .values({ tenantId, nome: `Vestido ${sufixo}`, slug: `vestido-${sufixo}` })
      .returning();
    const [variacao] = await tx
      .insert(variacoes)
      .values({
        tenantId,
        produtoId: produto!.id,
        sku: `VES-${sufixo}`,
        assinatura: '',
        precoCentavos: PRECO,
      })
      .returning();
    await tx
      .insert(estoqueSaldos)
      .values({ tenantId, variacaoId: variacao!.id, disponivel: saldo });
    return variacao!.id;
  });
}

function novoPedido(tenantId: string, variacaoId: string, quantidade: number): NovoPedido {
  return {
    tenantId,
    metodoPagamento: 'pix',
    cliente: {
      email: 'ana@exemplo.com',
      nome: 'Ana Souza',
      cpf: '52998224725',
      telefone: '11987654321',
    },
    endereco: {
      cep: '01310100',
      logradouro: 'Av. Paulista',
      numero: '1000',
      bairro: 'Bela Vista',
      cidade: 'São Paulo',
      uf: 'SP',
    },
    chaveIdempotencia: randomUUID(),
    hashCorpo: 'a'.repeat(64),
    carrinhoResumo: 'c'.repeat(64),
    freteCentavos: FRETE,
    itens: [
      {
        variacaoId,
        produtoNome: 'Vestido',
        variacaoDescricao: '',
        sku: null,
        precoUnitarioCentavos: PRECO,
        quantidade,
      },
    ],
  };
}

/** Pedido Pix; vencido: criado há mais que a validade da reserva. */
async function criarPedido(
  tenantId: string,
  opcoes: {
    vencido?: boolean;
    /** Minutos depois do prazo (com vencido). Padrão: 1. */
    vencidoHaMin?: number;
    saldo?: number;
    quantidade?: number;
    variacaoId?: string;
  } = {},
) {
  const variacaoId = opcoes.variacaoId ?? (await variacaoComSaldo(tenantId, opcoes.saldo ?? 5));
  const agora = opcoes.vencido
    ? new Date(Date.now() - (VALIDADE_RESERVA_MIN.pix + (opcoes.vencidoHaMin ?? 1)) * 60_000)
    : new Date();
  const pedido = await naLojaTx(tenantId, (tx) =>
    pedidosService.criar(tx, novoPedido(tenantId, variacaoId, opcoes.quantidade ?? 1), agora),
  );
  return { pedido, variacaoId };
}

/**
 * Cobrança Pix pendente no falso e no banco. (O consumidor de pedido.criado não cobra pedido perto
 * de vencer; aqui o pedido já nasce vencido.)
 */
async function cobrar(
  tenantId: string,
  pedidoId: string,
  valorCentavos: number,
  metodo: 'pix' | 'cartao' = 'pix',
) {
  const chave = chaveCobranca(pedidoId);
  const criada = await comoJob(tenantId, () =>
    provedor.criarCobranca({
      chaveIdempotencia: chave,
      valorCentavos,
      metodo,
      expiraEm: new Date(),
      cliente: { nome: 'Ana Souza', cpf: '52998224725', email: 'ana@exemplo.com' },
    }),
  );
  const [pagamento] = await naLojaTx(tenantId, (tx) =>
    tx
      .insert(pagamentos)
      .values({
        tenantId,
        pedidoId,
        provedor: 'falso',
        chaveIdempotencia: chave,
        metodo,
        valorCentavos,
        idExterno: criada.idExterno,
        pixCopiaCola: criada.pixCopiaCola,
        expiraEm: new Date(),
      })
      .returning({ id: pagamentos.id }),
  );
  return { idExterno: criada.idExterno, pagamentoId: pagamento!.id };
}

/** O comprador paga no provedor, e o webhook nunca chega. */
const pagarNoProvedor = (tenantId: string, idExterno: string) =>
  comoJob(tenantId, () => provedor.simularPagamento(idExterno));

const consultar = <T extends pg.QueryResultRow>(loja: string, sql: string, params: unknown[]) =>
  naLoja(poolApp, loja, async (c) => (await c.query<T>(sql, params)).rows);

const statusPedido = async (loja: string, pedidoId: string) =>
  (
    await consultar<{ status: string }>(loja, 'select status from pedidos where id = $1', [
      pedidoId,
    ])
  )[0]?.status;

const statusPagamento = async (loja: string, pagamentoId: string) =>
  (
    await consultar<{ status: string }>(loja, 'select status from pagamentos where id = $1', [
      pagamentoId,
    ])
  )[0]?.status;

const reservas = async (loja: string, pedidoId: string) =>
  (
    await consultar<{ status: string }>(
      loja,
      'select status from reservas_estoque where pedido_id = $1 order by status',
      [pedidoId],
    )
  ).map((r) => r.status);

const saldo = async (loja: string, variacaoId: string) =>
  (
    await consultar<{ disponivel: number; reservado: number }>(
      loja,
      'select disponivel, reservado from estoque_saldos where variacao_id = $1',
      [variacaoId],
    )
  )[0];

const eventos = (loja: string, tipo: string, campo: string, valor: string) =>
  consultar<{ dados: Record<string, unknown> }>(
    loja,
    `select dados from outbox_eventos where tipo = $1 and dados->>'${campo}' = $2`,
    [tipo, valor],
  );

const expirar = (tenantId: string, pedidoId: string, servico = expiracao) =>
  comoJob(tenantId, () => servico.expirarPedido(pedidoId));

const reconsultar = (tenantId: string, pagamentoId: string) =>
  comoJob(tenantId, () => expiracao.reconsultarCobranca(pagamentoId));

describe('expiração de pedidos', () => {
  it('vencido sem pagamento: expira, libera a reserva e grava pedido.expirado uma vez', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true });
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 4, reservado: 1 });

    expect(await expirar(A, pedido.id)).toBe('expirado');
    expect(await expirar(A, pedido.id)).toBe('ignorado');

    expect(await statusPedido(A, pedido.id)).toBe('expirado');
    expect(await reservas(A, pedido.id)).toEqual(['liberada']);
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 5, reservado: 0 });
    expect(await eventos(A, 'pedido.expirado', 'pedidoId', pedido.id)).toHaveLength(1);
  });

  it('vencido com a cobrança paga no provedor (webhook perdido): fica pago, não expira', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);
    expect(await pagarNoProvedor(A, idExterno)).toBe(true);

    expect(await expirar(A, pedido.id)).toBe('pago');

    expect(await statusPedido(A, pedido.id)).toBe('pago');
    expect(await statusPagamento(A, pagamentoId)).toBe('aprovado');
    expect(await reservas(A, pedido.id)).toEqual(['baixada']);
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 4, reservado: 0 });
    expect(await eventos(A, 'pedido.expirado', 'pedidoId', pedido.id)).toHaveLength(0);
    expect(await eventos(A, 'pedido.pago', 'pedidoId', pedido.id)).toHaveLength(1);
  });

  it('vencido com cobrança pendente: expira e o pagamento continua pendente', async () => {
    const { pedido } = await criarPedido(A, { vencido: true });
    const { pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);

    expect(await expirar(A, pedido.id)).toBe('expirado');
    expect(await statusPagamento(A, pagamentoId)).toBe('pendente');
  });

  it('cartão vencido com cobrança pendente: cancela no provedor, expira e o pagamento fica cancelado', async () => {
    const { pedido } = await criarPedido(A, { vencido: true });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos, 'cartao');

    expect(await expirar(A, pedido.id)).toBe('expirado');
    expect(await statusPagamento(A, pagamentoId)).toBe('cancelado');
    const [falsa] = await consultar<{ status: string }>(
      A,
      'select status from cobrancas_falsas where id_externo = $1',
      [idExterno],
    );
    expect(falsa!.status).toBe('cancelado');
    // A fatura cancelada não pode mais ser paga.
    expect(await pagarNoProvedor(A, idExterno)).toBe(false);
  });

  it('cartão vencido já pago no provedor: confirma, não cancela', async () => {
    const { pedido } = await criarPedido(A, { vencido: true });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos, 'cartao');
    expect(await pagarNoProvedor(A, idExterno)).toBe(true);

    expect(await expirar(A, pedido.id)).toBe('pago');
    expect(await statusPagamento(A, pagamentoId)).toBe('aprovado');
  });

  it('reconsulta de cartão pendente de pedido já expirado: cancela a fatura (M1 da revisão da 4a)', async () => {
    const { pedido } = await criarPedido(A, { vencido: true });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos, 'cartao');
    // Expirado sem cancelar (a fatura chegou depois, ou o cancelamento falhou).
    await naLojaTx(A, (tx) => pedidosService.transicionar(tx, A, pedido.id, 'expirado'));

    expect(await reconsultar(A, pagamentoId)).toBe('ignorado');
    expect(await statusPagamento(A, pagamentoId)).toBe('cancelado');
    expect(await pagarNoProvedor(A, idExterno)).toBe(false);
  });

  it('cartão com a fatura desconhecida no provedor: expira, mas o pagamento fica pendente (M2)', async () => {
    const { pedido } = await criarPedido(A, { vencido: true });
    const { pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos, 'cartao');
    const semFatura: ProvedorPagamento = {
      nome: 'falso',
      criarCobranca: () => Promise.reject(new Error('não usado')),
      consultarCobranca: () => Promise.resolve(null),
      cancelarCobranca: () => Promise.resolve('inexistente' as const),
      validarWebhook: () => null,
      testarConexao: () => Promise.resolve(),
      estornar: () => Promise.resolve('solicitado' as const),
      listarCobrancas: () => Promise.resolve({ cobrancas: [], temMais: false }),
    };
    const servico = new ExpiracaoPedidosService(
      banco,
      contexto,
      pedidosService,
      new ConfirmacaoPagamentoService(banco, pedidosService, resolvedorCom(semFatura), contexto),
      resolvedorCom(semFatura),
    );
    expect(await expirar(A, pedido.id, servico)).toBe('expirado');
    expect(await statusPagamento(A, pagamentoId)).toBe('pendente');
  });

  it('provedor com erro: não expira (a fila repete)', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true });
    await cobrar(A, pedido.id, pedido.totalCentavos);
    const foraDoAr: ProvedorPagamento = {
      nome: 'falso',
      criarCobranca: () => Promise.reject(new Error('não usado')),
      consultarCobranca: () =>
        Promise.reject(new ErroProvedorPagamento('indisponivel', 'Fora do ar.', true)),
      validarWebhook: () => null,
      testarConexao: () => Promise.resolve(),
      estornar: () => Promise.resolve('solicitado' as const),
      listarCobrancas: () => Promise.resolve({ cobrancas: [], temMais: false }),
      cancelarCobranca: () => Promise.resolve('inexistente' as const),
    };
    const semProvedor = new ExpiracaoPedidosService(
      banco,
      contexto,
      pedidosService,
      new ConfirmacaoPagamentoService(banco, pedidosService, resolvedorCom(foraDoAr), contexto),
      resolvedorCom(foraDoAr),
    );

    await expect(expirar(A, pedido.id, semProvedor)).rejects.toBeInstanceOf(ErroProvedorPagamento);
    expect(await statusPedido(A, pedido.id)).toBe('aguardando_pagamento');
    expect(await reservas(A, pedido.id)).toEqual(['ativa']);
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 4, reservado: 1 });
  });

  it('provedor com erro por mais de 1 h depois do prazo: expira sem consulta', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true, vencidoHaMin: 61 });
    const { pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);
    const foraDoAr: ProvedorPagamento = {
      nome: 'falso',
      criarCobranca: () => Promise.reject(new Error('não usado')),
      consultarCobranca: () =>
        Promise.reject(new ErroProvedorPagamento('indisponivel', 'Fora do ar.', true)),
      validarWebhook: () => null,
      testarConexao: () => Promise.resolve(),
      estornar: () => Promise.resolve('solicitado' as const),
      listarCobrancas: () => Promise.resolve({ cobrancas: [], temMais: false }),
      cancelarCobranca: () => Promise.resolve('inexistente' as const),
    };
    const semProvedor = new ExpiracaoPedidosService(
      banco,
      contexto,
      pedidosService,
      new ConfirmacaoPagamentoService(banco, pedidosService, resolvedorCom(foraDoAr), contexto),
      resolvedorCom(foraDoAr),
    );

    expect(await expirar(A, pedido.id, semProvedor)).toBe('expirado');
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 5, reservado: 0 });
    // O pagamento segue pendente: a reconsulta e o webhook ainda cobrem um pagamento tardio.
    expect(await statusPagamento(A, pagamentoId)).toBe('pendente');
  });

  it('pedido no prazo não é tocado nem listado pela varredura', async () => {
    const { pedido } = await criarPedido(A);
    expect(await expirar(A, pedido.id)).toBe('ignorado');
    expect(await statusPedido(A, pedido.id)).toBe('aguardando_pagamento');
    const vencidos = await varredor.pedidosAExpirar(1000);
    expect(vencidos.map((p) => p.pedidoId)).not.toContain(pedido.id);
  });

  it('concorrência: duas expirações simultâneas dão um único pedido.expirado e uma liberação', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true });
    const desfechos = await Promise.all([expirar(A, pedido.id), expirar(A, pedido.id)]);
    expect(desfechos.sort()).toEqual(['expirado', 'ignorado']);
    expect(await eventos(A, 'pedido.expirado', 'pedidoId', pedido.id)).toHaveLength(1);
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 5, reservado: 0 });
  });

  it('concorrência: expiração junto com a confirmação termina pago, com um evento de cada', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);
    await pagarNoProvedor(A, idExterno);

    await Promise.all([
      expirar(A, pedido.id),
      comoJob(A, () => confirmacao.confirmarCobranca(A, 'falso', idExterno)),
    ]);

    expect(await statusPedido(A, pedido.id)).toBe('pago');
    expect(await statusPagamento(A, pagamentoId)).toBe('aprovado');
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 4, reservado: 0 });
    expect(await eventos(A, 'pedido.pago', 'pedidoId', pedido.id)).toHaveLength(1);
    expect(await eventos(A, 'pagamento.aprovado', 'pagamentoId', pagamentoId)).toHaveLength(1);
    expect(await eventos(A, 'pagamento.divergente', 'pagamentoId', pagamentoId)).toHaveLength(0);
  });
});

describe('pagamento tardio (reconsulta depois da expiração)', () => {
  it('com saldo: expirado → pago, nova reserva baixada e pedido.pago', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);
    expect(await expirar(A, pedido.id)).toBe('expirado');

    // A varredura lista a cobrança pendente do pedido recém-expirado.
    const aReconsultar = await varredor.cobrancasAReconsultar(1000);
    expect(aReconsultar).toContainEqual({ tenantId: A, pagamentoId });

    await pagarNoProvedor(A, idExterno);
    expect(await reconsultar(A, pagamentoId)).toBe('aprovado');
    expect(await reconsultar(A, pagamentoId)).toBe('ignorado');

    expect(await statusPedido(A, pedido.id)).toBe('pago');
    expect(await statusPagamento(A, pagamentoId)).toBe('aprovado');
    expect(await reservas(A, pedido.id)).toEqual(['baixada', 'liberada']);
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 4, reservado: 0 });
    expect(await eventos(A, 'pedido.pago', 'pedidoId', pedido.id)).toHaveLength(1);
    expect(await eventos(A, 'pagamento.aprovado', 'pagamentoId', pagamentoId)).toHaveLength(1);
    expect((await varredor.cobrancasAReconsultar(1000)).map((c) => c.pagamentoId)).not.toContain(
      pagamentoId,
    );
  });

  it('sem saldo: pagamento.divergente sem_saldo, saldo intacto e pedido segue expirado', async () => {
    const { pedido, variacaoId } = await criarPedido(A, { vencido: true, saldo: 1 });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);
    expect(await expirar(A, pedido.id)).toBe('expirado');
    // Outro comprador leva a última peça.
    await criarPedido(A, { variacaoId });
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 0, reservado: 1 });

    await pagarNoProvedor(A, idExterno);
    expect(await reconsultar(A, pagamentoId)).toBe('divergente_sem_saldo');
    expect(await comoJob(A, () => confirmacao.confirmarCobranca(A, 'falso', idExterno))).toBe(
      'ja_aprovado',
    );

    expect(await statusPedido(A, pedido.id)).toBe('expirado');
    expect(await statusPagamento(A, pagamentoId)).toBe('aprovado');
    expect(await reservas(A, pedido.id)).toEqual(['liberada']);
    expect(await saldo(A, variacaoId)).toEqual({ disponivel: 0, reservado: 1 });
    const divergentes = await eventos(A, 'pagamento.divergente', 'pagamentoId', pagamentoId);
    expect(divergentes.map((e) => e.dados.motivo)).toEqual(['sem_saldo']);
    expect(await eventos(A, 'pedido.pago', 'pedidoId', pedido.id)).toHaveLength(0);
  });

  it('pedido cancelado e pago: pedido_encerrado, como antes', async () => {
    const { pedido } = await criarPedido(A);
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);
    await naLojaTx(A, (tx) => pedidosService.transicionar(tx, A, pedido.id, 'cancelado'));
    await pagarNoProvedor(A, idExterno);

    expect(await reconsultar(A, pagamentoId)).toBe('divergente_pedido_encerrado');
    expect(await statusPedido(A, pedido.id)).toBe('cancelado');
    const divergentes = await eventos(A, 'pagamento.divergente', 'pagamentoId', pagamentoId);
    expect(divergentes.map((e) => e.dados.motivo)).toEqual(['pedido_encerrado']);
  });
});

// Decisão 0011: a suspensão fecha a loja, mas o dinheiro que entrou continua sendo confirmado.
describe('loja suspensa', () => {
  it('o pagamento é confirmado e o pedido vencido expira, sem mudança', async () => {
    const plataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 1 });
    let loja: string;
    try {
      const { rows } = await plataforma.query<{ id: string }>(
        `insert into tenants (nome, subdominio, documento, status, ativada_em, suspensa_em,
           motivo_suspensao)
         values ('Loja suspensa', $1, '52998224725', 'suspensa', now(), now(), 'falta_pagamento')
         returning id`,
        [`suspensa-${randomUUID().slice(0, 8)}`],
      );
      loja = rows[0]!.id;
    } finally {
      await plataforma.end();
    }
    const vencidos = [
      await criarPedido(loja, { vencido: true }),
      await criarPedido(loja, { vencido: true }),
    ] as const;
    const [pago, abandonado] = [vencidos[0].pedido, vencidos[1].pedido];
    const { idExterno, pagamentoId } = await cobrar(loja, pago.id, pago.totalCentavos);
    await pagarNoProvedor(loja, idExterno);

    expect(await varredor.pedidosAExpirar(1000)).toEqual(
      expect.arrayContaining(
        [pago, abandonado].map(({ id }) => ({ tenantId: loja, pedidoId: id })),
      ),
    );
    expect(await expirar(loja, pago.id)).toBe('pago');
    expect(await statusPagamento(loja, pagamentoId)).toBe('aprovado');
    expect(await expirar(loja, abandonado.id)).toBe('expirado');
    expect(await statusPedido(loja, abandonado.id)).toBe('expirado');
  });
});

describe('expiração: isolamento entre lojas', () => {
  it('a varredura lista pedidos das duas lojas, mas o job só altera a loja do contexto', async () => {
    const deA = await criarPedido(A, { vencido: true });
    const deB = await criarPedido(B, { vencido: true });
    const vencidos = await varredor.pedidosAExpirar(1000);
    expect(vencidos).toContainEqual({ tenantId: A, pedidoId: deA.pedido.id });
    expect(vencidos).toContainEqual({ tenantId: B, pedidoId: deB.pedido.id });

    // Job com a loja trocada: o pedido da A não existe na B.
    expect(await expirar(B, deA.pedido.id)).toBe('ignorado');
    expect(await statusPedido(A, deA.pedido.id)).toBe('aguardando_pagamento');

    expect(await expirar(B, deB.pedido.id)).toBe('expirado');
    expect(await statusPedido(A, deA.pedido.id)).toBe('aguardando_pagamento');
    expect(await expirar(A, deA.pedido.id)).toBe('expirado');
  });

  it('reconsulta com a loja trocada não acha o pagamento', async () => {
    const { pedido } = await criarPedido(A, { vencido: true });
    const { idExterno, pagamentoId } = await cobrar(A, pedido.id, pedido.totalCentavos);
    await expirar(A, pedido.id);
    await pagarNoProvedor(A, idExterno);
    expect(await reconsultar(B, pagamentoId)).toBe('ignorado');
    expect(await statusPagamento(A, pagamentoId)).toBe('pendente');
  });

  it('com o papel app, as funções só expõem (loja, id); sem loja, as tabelas seguem vazias', async () => {
    await criarPedido(A, { vencido: true });
    const { rows, fields } = await poolApp.query('select * from pedidos_a_expirar(5)');
    expect(rows.length).toBeGreaterThan(0);
    expect(fields.map((f) => f.name)).toEqual(['tenant_id', 'pedido_id']);
    const reconsulta = await poolApp.query('select * from cobrancas_a_reconsultar(5)');
    expect(reconsulta.fields.map((f) => f.name)).toEqual(['tenant_id', 'pagamento_id']);

    const semLoja = await naLoja(poolApp, null, async (c) => ({
      pedidos: (await c.query<{ n: number }>('select count(*)::int as n from pedidos')).rows[0]!.n,
      pagamentos: (await c.query<{ n: number }>('select count(*)::int as n from pagamentos'))
        .rows[0]!.n,
    }));
    expect(semLoja).toEqual({ pedidos: 0, pagamentos: 0 });
  });
});

describe('tarefas: varredura e jobs na fila', () => {
  let configuracao: Configuracao;
  let fila: Queue;
  let tarefas: TarefasExpiracao;

  beforeAll(() => {
    configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
    fila = new Queue(NOME_FILA_TAREFAS, {
      connection: new Redis(configuracao.REDIS_URL, { maxRetriesPerRequest: null }),
      prefix: configuracao.FILAS_PREFIXO,
    });
    tarefas = new TarefasExpiracao(
      configuracao,
      fila,
      contexto,
      varredor,
      expiracao,
      // A conexão ioredis da fila serve para a trava do estorno.
      new EstornoPagamentoService(
        banco,
        contexto,
        resolvedorCom(provedor),
        fila.opts.connection as unknown as Redis,
      ),
    );
  });
  afterAll(async () => {
    await fila.obliterate({ force: true });
    await fila.close();
  });

  it('a varredura enfileira um job por pedido vencido, sem duplicar, e o job expira na loja dele', async () => {
    const { pedido } = await criarPedido(B, { vencido: true });
    await tarefas.varrer();
    await tarefas.varrer();

    const job = await fila.getJob(idJobExpirar(pedido.id));
    expect(job?.name).toBe(TAREFA_EXPIRAR_PEDIDO);
    // Só ids nos dados do job.
    expect(job?.data).toEqual({ tenantId: B, pedidoId: pedido.id });
    const iguais = (await fila.getJobs(['waiting', 'delayed'])).filter(
      (j) => j.id === idJobExpirar(pedido.id),
    );
    expect(iguais).toHaveLength(1);

    expect(await tarefas.executar(job!)).toBe('expirado');
    expect(await statusPedido(B, pedido.id)).toBe('expirado');
  });

  it('job malformado ou desconhecido falha sem nova tentativa', async () => {
    await expect(
      tarefas.executar({ id: 'x', name: TAREFA_EXPIRAR_PEDIDO, data: { pedidoId: randomUUID() } }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(tarefas.executar({ id: 'y', name: 'outra', data: {} })).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});

describe('tarefas: scheduler no worker', () => {
  let worker: INestApplicationContext | undefined;

  afterAll(async () => {
    const fila = worker?.get<Queue>(FILA_TAREFAS, { strict: false });
    await fila?.removeJobScheduler(TAREFA_VARRER_EXPIRADOS);
    await worker?.close();
  });

  it('com EXPIRACAO_LIGADA=sim, o worker registra um scheduler com o intervalo da configuração', async () => {
    // Intervalo longo: o teste só confere o registro (a varredura é coberta acima).
    const configuracao = carregarConfiguracao({
      ...process.env,
      LOG_LEVEL: 'silent',
      EXPIRACAO_LIGADA: 'sim',
      EXPIRACAO_INTERVALO_MS: '3600000',
      FILAS_PREFIXO: `${process.env.FILAS_PREFIXO}-sched`,
    });
    const modulo = await Test.createTestingModule({
      imports: [WorkerModule.registrar(configuracao)],
    }).compile();
    modulo.useLogger(false);
    worker = await modulo.init();

    const fila = worker.get<Queue>(FILA_TAREFAS, { strict: false });
    const schedulers = await fila.getJobSchedulers();
    expect(schedulers.map((s) => ({ id: s.key, every: Number(s.every) }))).toEqual([
      { id: TAREFA_VARRER_EXPIRADOS, every: 3_600_000 },
    ]);
  });
});
