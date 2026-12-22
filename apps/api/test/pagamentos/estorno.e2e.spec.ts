import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  estornoConflitoSchema,
  listaPedidosPainelRespostaSchema,
  pagamentoPainelSchema,
  pedidoDetalhePainelSchema,
  pedidoRespostaSchema,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { VarredorPedidos } from '../../src/infra/banco/varredor-pedidos.service.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { REDIS } from '../../src/infra/redis/redis.module.js';
import type { DadosJobEvento } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { CobrancaPedidoConsumidor } from '../../src/modules/pagamentos/cobranca-pedido.consumidor.js';
import { ConfirmacaoPagamentoService } from '../../src/modules/pagamentos/confirmacao-pagamento.service.js';
import {
  EVENTO_ESTORNO_FALHOU,
  EVENTO_ESTORNO_SOLICITADO,
} from '../../src/modules/pagamentos/estorno-pagamento.js';
import { EstornoPagamentoConsumidor } from '../../src/modules/pagamentos/estorno-pagamento.consumidor.js';
import { EstornoPagamentoService } from '../../src/modules/pagamentos/estorno-pagamento.service.js';
import { chaveRedisDaLoja } from '../../src/infra/redis/chaves.js';
import { ErroProvedorPagamento } from '../../src/modules/pagamentos/provedor-pagamento.js';
import { ProvedorPagamentoFalso } from '../../src/modules/pagamentos/provedor-pagamento-falso.js';
import type { ProvedorPagamento } from '../../src/modules/pagamentos/provedor-pagamento.js';
import { PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { resolvedorCom } from '../apoio/pagamentos.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Estorno de pagamentos divergentes (etapa 5, fatia 5a; decisão 0008), com o provedor falso.
const { aurora, brisa } = SEMENTE.lojas;
const PRECO = 5000;
const FRETE = 2000;
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };

let app: NestFastifyApplication;
let pool: pg.Pool;
let contexto: ContextoRequisicao;
let pedidosService: PedidosService;
let provedor: ProvedorPagamentoFalso;
let cobranca: CobrancaPedidoConsumidor;
let confirmacao: ConfirmacaoPagamentoService;
let estornos: EstornoPagamentoService;

const LOJAS = {
  aurora: {
    id: aurora.id,
    host: hostDaLoja(aurora.subdominio),
    dono: SEMENTE.lojistas.donoAurora,
    operador: SEMENTE.lojistas.operadorAurora,
  },
  brisa: {
    id: brisa.id,
    host: hostDaLoja(brisa.subdominio),
    dono: SEMENTE.lojistas.donoBrisa,
    operador: SEMENTE.lojistas.operadorBrisa,
  },
};
type Loja = (typeof LOJAS)[keyof typeof LOJAS];

function novoCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return d.join('');
}

let momento = Date.now();
function vitrine(
  loja: Loja,
  metodo: 'GET' | 'POST',
  caminho: string,
  corpo: unknown,
  token: string,
  chave?: string,
) {
  const texto = corpo === undefined ? undefined : JSON.stringify(corpo);
  momento = Math.max(Date.now(), momento + 1);
  return app.inject({
    method: metodo,
    url: caminho,
    headers: {
      ...comoVitrine(loja.host, metodo, caminho, {
        corpo: texto,
        carrinho: token,
        ip: ipAleatorio(),
        momento,
        idempotencia: chave,
      }),
      ...(texto ? { 'content-type': 'application/json' } : {}),
    },
    ...(texto ? { payload: texto } : {}),
  });
}

const consultar = <T extends pg.QueryResultRow>(
  loja: string,
  sql: string,
  params: unknown[] = [],
) => naLoja(pool, loja, async (c) => (await c.query<T>(sql, params)).rows);

const comoJob = <T>(tenantId: string, fn: () => Promise<T>) =>
  executarJobDaLoja(contexto, { tenantId }, null, fn);

interface LinhaPagamento {
  id: string;
  status: string;
  id_externo: string;
  divergencia: string | null;
  estorno_estado: string | null;
  estorno_erro_codigo: string | null;
}

const pagamentoDo = async (loja: string, pagamentoId: string) =>
  (
    await consultar<LinhaPagamento>(
      loja,
      `select id, status, id_externo, divergencia, estorno_estado, estorno_erro_codigo
       from pagamentos where id = $1`,
      [pagamentoId],
    )
  )[0]!;

/** Pedido Pix pago no falso, com a cobrança criada; ainda não confirmado. */
async function pedidoPago(loja: Loja = LOJAS.aurora) {
  const produto = await app.inject({
    method: 'POST',
    url: '/painel/produtos',
    headers: comoLojista(loja.dono.id, loja.id),
    payload: {
      nome: `Estorno ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ custoCentavos: 1000, ...MEDIDAS, precoCentavos: PRECO, estoqueInicial: 1 }],
    },
  });
  expect(produto.statusCode, produto.body).toBe(201);
  const variacaoId = produtoPainelRespostaSchema.parse(produto.json()).variacoes[0]!.id;
  const token = randomBytes(32).toString('base64url');
  const item = await vitrine(
    loja,
    'POST',
    '/vitrine/carrinho/itens',
    { variacaoId, quantidade: 1 },
    token,
  );
  expect(item.statusCode, item.body).toBe(200);
  const resposta = await vitrine(
    loja,
    'POST',
    '/vitrine/checkout',
    {
      cliente: {
        email: 'ana@exemplo.com',
        nome: 'Ana Souza',
        cpf: novoCpf(),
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
      metodoPagamento: 'pix',
      totalEsperadoCentavos: PRECO + FRETE,
    },
    token,
    randomUUID(),
  );
  expect(resposta.statusCode, resposta.body).toBe(201);
  const pedido = pedidoRespostaSchema.parse(resposta.json());
  const evento: DadosJobEvento = {
    tenantId: loja.id,
    eventoId: randomUUID(),
    tipo: 'pedido.criado',
    agregadoId: pedido.id,
    dados: { pedidoId: pedido.id },
  };
  await executarJobDaLoja(contexto, evento, null, () => cobranca.tratar(evento));
  const [pagamento] = await consultar<{ id: string; id_externo: string }>(
    loja.id,
    'select id, id_externo from pagamentos where pedido_id = $1',
    [pedido.id],
  );
  expect(await comoJob(loja.id, () => provedor.simularPagamento(pagamento!.id_externo))).toBe(true);
  return { pedido, variacaoId, pagamentoId: pagamento!.id, idExterno: pagamento!.id_externo };
}

const transicionar = (loja: string, pedidoId: string, para: 'cancelado' | 'expirado') =>
  executarTransacao(pool, loja, (tx) => pedidosService.transicionar(tx, loja, pedidoId, para));

const confirmar = (loja: string, idExterno: string, servico = confirmacao) =>
  comoJob(loja, () => servico.confirmarCobranca(loja, 'falso', idExterno));

/** Pago depois de o pedido ser cancelado: divergente `pedido_encerrado`. */
async function divergente(loja: Loja = LOJAS.aurora) {
  const pago = await pedidoPago(loja);
  await transicionar(loja.id, pago.pedido.id, 'cancelado');
  expect(await confirmar(loja.id, pago.idExterno)).toBe('divergente_pedido_encerrado');
  return pago;
}

const rotaEstorno = (pedidoId: string, pagamentoId: string) =>
  `/painel/pedidos/${pedidoId}/pagamentos/${pagamentoId}/estornar`;

const estornar = (loja: Loja, pedidoId: string, pagamentoId: string, quem: string = loja.dono.id) =>
  app.inject({
    method: 'POST',
    url: rotaEstorno(pedidoId, pagamentoId),
    headers: comoLojista(quem, loja.id),
  });

async function detalhe(loja: Loja, pedidoId: string) {
  const resposta = await app.inject({
    method: 'GET',
    url: `/painel/pedidos/${pedidoId}`,
    headers: comoLojista(loja.dono.id, loja.id),
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return pedidoDetalhePainelSchema.parse(resposta.json());
}

async function aDevolver(loja: Loja) {
  const resposta = await app.inject({
    method: 'GET',
    url: '/painel/pedidos?aDevolver=true&porPagina=100',
    headers: comoLojista(loja.dono.id, loja.id),
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return listaPedidosPainelRespostaSchema.parse(resposta.json()).itens;
}

const eventosDe = (loja: string, tipo: string, pagamentoId: string) =>
  consultar<{ id: string; agregado_id: string; dados: Record<string, unknown> }>(
    loja,
    `select id, agregado_id, dados from outbox_eventos
     where tipo = $1 and agregado_id = $2 order by criado_em, id`,
    [tipo, pagamentoId],
  );

/** Entrega o último `pagamento.estorno_solicitado` ao consumidor, como o despachante. */
async function processarEstorno(loja: string, pagamentoId: string, servico = estornos) {
  const linhas = await eventosDe(loja, EVENTO_ESTORNO_SOLICITADO, pagamentoId);
  const linha = linhas.at(-1)!;
  const job: DadosJobEvento = {
    tenantId: loja,
    eventoId: linha.id,
    tipo: EVENTO_ESTORNO_SOLICITADO,
    agregadoId: linha.agregado_id,
    dados: linha.dados,
  };
  const consumidor = new EstornoPagamentoConsumidor(servico);
  return executarJobDaLoja(contexto, job, job.eventoId, () => consumidor.estornar(job));
}

const auditoria = (loja: string, pagamentoId: string) =>
  consultar<{ acao: string; ator_tipo: string; dados: Record<string, unknown> }>(
    loja,
    'select acao, ator_tipo, dados from auditoria_loja where alvo = $1 order by criado_em, id',
    [`pagamento:${pagamentoId}`],
  );

/** Provedor em que o estorno fica em andamento (como no Asaas) até o teste concluí-lo. */
function provedorLento(): ProvedorPagamento {
  return {
    nome: provedor.nome,
    criarCobranca: (d) => provedor.criarCobranca(d),
    consultarCobranca: async (id) => {
      const real = await provedor.consultarCobranca(id);
      return real && { ...real, estornoEmAndamento: real.status === 'pago' };
    },
    cancelarCobranca: (id) => provedor.cancelarCobranca(id),
    validarWebhook: () => null,
    testarConexao: () => Promise.resolve(),
    estornar: () => Promise.resolve('solicitado' as const),
    listarCobrancas: () => Promise.resolve({ cobrancas: [], temMais: false }),
  };
}

/** O provedor falso conclui o estorno (a cobrança passa a estornada). */
const concluirNoProvedor = (loja: string, idExterno: string) =>
  consultar(loja, "update cobrancas_falsas set status = 'estornado' where id_externo = $1", [
    idExterno,
  ]);

beforeAll(async () => {
  app = await criarApp();
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 4 });
  const banco = app.get(BancoLoja);
  contexto = app.get(ContextoRequisicao);
  pedidosService = app.get(PedidosService, { strict: false });
  provedor = app.get(ProvedorPagamentoFalso, { strict: false });
  cobranca = new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(provedor));
  confirmacao = new ConfirmacaoPagamentoService(
    banco,
    pedidosService,
    resolvedorCom(provedor),
    contexto,
  );
  estornos = app.get(EstornoPagamentoService, { strict: false });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('divergência marcada no pagamento', () => {
  it('sem saldo: pago depois de expirar sem estoque fica aprovado com a divergência e a devolver', async () => {
    const { pedido, variacaoId, pagamentoId, idExterno } = await pedidoPago();
    await transicionar(aurora.id, pedido.id, 'expirado');
    await consultar(aurora.id, 'update estoque_saldos set disponivel = 0 where variacao_id = $1', [
      variacaoId,
    ]);
    expect(await confirmar(aurora.id, idExterno)).toBe('divergente_sem_saldo');
    expect(await pagamentoDo(aurora.id, pagamentoId)).toMatchObject({
      status: 'aprovado',
      divergencia: 'sem_saldo',
      estorno_estado: null,
    });
    const linha = (await aDevolver(LOJAS.aurora)).find((p) => p.id === pedido.id);
    expect(linha).toMatchObject({ status: 'expirado', aDevolver: true });
    const pagamento = (await detalhe(LOJAS.aurora, pedido.id)).pagamentos[0]!;
    expect(pagamento).toMatchObject({
      id: pagamentoId,
      divergencia: 'sem_saldo',
      estorno: null,
      estornavel: true,
    });
    // Pagou o cobrado: o recebido é o próprio valor da cobrança.
    expect(pagamento.valorRecebidoCentavos).toBe(pagamento.valorCentavos);
  });

  it('valor diferente: o pagamento passa a aprovado com a divergência; a confirmação repetida não muda nada', async () => {
    const { pedido, pagamentoId, idExterno } = await pedidoPago();
    const outroValor: ProvedorPagamento = {
      ...provedorLento(),
      consultarCobranca: async (id) => {
        const real = await provedor.consultarCobranca(id);
        return real && { ...real, valorCentavos: real.valorCentavos - 1 };
      },
    };
    const servico = new ConfirmacaoPagamentoService(
      app.get(BancoLoja),
      pedidosService,
      resolvedorCom(outroValor),
      contexto,
    );
    expect(await confirmar(aurora.id, idExterno, servico)).toBe('divergente_valor');
    expect(await confirmar(aurora.id, idExterno, servico)).toBe('ja_aprovado');
    expect(await pagamentoDo(aurora.id, pagamentoId)).toMatchObject({
      status: 'aprovado',
      divergencia: 'valor',
    });
    const consultado = await detalhe(LOJAS.aurora, pedido.id);
    expect(consultado.status).toBe('aguardando_pagamento');
    expect(consultado.aDevolver).toBe(true);
    const cobrado = consultado.pagamentos[0]!;
    expect(cobrado).toMatchObject({ divergencia: 'valor', estornavel: true });
    // O valor pago (diferente do cobrado) fica gravado e sai no painel; a repetição não o muda.
    expect(cobrado.valorRecebidoCentavos).toBe(cobrado.valorCentavos - 1);
    // O estorno devolve o total recebido.
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('concluido');
    expect((await pagamentoDo(aurora.id, pagamentoId)).status).toBe('estornado');
    // O evento leva o valor devolvido: o recebido, não o cobrado.
    const [estornado] = await eventosDe(aurora.id, 'pagamento.estornado', pagamentoId);
    expect(estornado!.dados).toMatchObject({ valorCentavos: cobrado.valorCentavos - 1 });
  });

  it('pagamento não divergente: estornavel false e a rota responde 409 nao_estornavel', async () => {
    const { pedido, pagamentoId, idExterno } = await pedidoPago();
    expect(await confirmar(aurora.id, idExterno)).toBe('aprovado');
    expect((await detalhe(LOJAS.aurora, pedido.id)).pagamentos[0]).toMatchObject({
      divergencia: null,
      valorRecebidoCentavos: null,
      estornavel: false,
    });
    const resposta = await estornar(LOJAS.aurora, pedido.id, pagamentoId);
    expect(resposta.statusCode).toBe(409);
    expect(estornoConflitoSchema.parse(resposta.json()).motivo).toBe('nao_estornavel');
    expect(await eventosDe(aurora.id, EVENTO_ESTORNO_SOLICITADO, pagamentoId)).toHaveLength(0);
  });
});

describe('estorno pelo dono', () => {
  it('fluxo: solicitar (202) → worker estorna → concluído, sai de "a devolver", eventos só com ids', async () => {
    const { pedido, pagamentoId, idExterno } = await divergente();
    const resposta = await estornar(LOJAS.aurora, pedido.id, pagamentoId);
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(pagamentoPainelSchema.parse(resposta.json())).toMatchObject({
      id: pagamentoId,
      status: 'aprovado',
      divergencia: 'pedido_encerrado',
      valorRecebidoCentavos: expect.any(Number) as number,
      estorno: { estado: 'solicitado', erroCodigo: null },
      estornavel: false,
    });
    const [solicitado] = await eventosDe(aurora.id, EVENTO_ESTORNO_SOLICITADO, pagamentoId);
    expect(solicitado!.dados).toEqual({ pagamentoId, marca: expect.any(String) as string });

    // Repetir o pedido com o estorno em andamento: 409, sem segundo evento.
    const repetido = await estornar(LOJAS.aurora, pedido.id, pagamentoId);
    expect(repetido.statusCode).toBe(409);
    expect(estornoConflitoSchema.parse(repetido.json()).motivo).toBe('estorno_em_andamento');

    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('concluido');
    // Evento repetido (entrega "pelo menos uma vez"): nada muda.
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('ignorado');
    expect(await pagamentoDo(aurora.id, pagamentoId)).toMatchObject({
      status: 'estornado',
      estorno_estado: 'concluido',
    });
    expect((await comoJob(aurora.id, () => provedor.consultarCobranca(idExterno)))?.status).toBe(
      'estornado',
    );
    const [estornado, ...outros] = await eventosDe(aurora.id, 'pagamento.estornado', pagamentoId);
    expect(outros).toHaveLength(0);
    expect(Object.keys(estornado!.dados).sort()).toEqual([
      'origem',
      'pagamentoId',
      'pedidoId',
      'valorCentavos',
    ]);
    expect(estornado!.dados).toMatchObject({ origem: 'painel' });
    expect((await aDevolver(LOJAS.aurora)).map((p) => p.id)).not.toContain(pedido.id);
    const consultado = await detalhe(LOJAS.aurora, pedido.id);
    expect(consultado.aDevolver).toBe(false);
    expect(consultado.pagamentos[0]).toMatchObject({
      status: 'estornado',
      estorno: { estado: 'concluido' },
      estornavel: false,
    });
    // Auditoria: quem pediu (o dono) e a conclusão (sistema), sem dado pessoal.
    const registros = await auditoria(aurora.id, pagamentoId);
    expect(registros.map((r) => [r.acao, r.ator_tipo])).toEqual([
      ['pagamento.estorno_solicitado', 'lojista'],
      ['pagamento.estornado', 'sistema'],
    ]);
    expect(registros[0]!.dados).toMatchObject({ provedor: 'falso', motivo: 'pedido_encerrado' });
    expect(JSON.stringify(registros)).not.toMatch(/Ana|ana@|11987654321/);
  });

  it('operador recebe 403; pedido ou pagamento de outro pedido dão 404', async () => {
    const { pedido, pagamentoId } = await divergente();
    const operador = await estornar(LOJAS.aurora, pedido.id, pagamentoId, LOJAS.aurora.operador.id);
    expect(operador.statusCode).toBe(403);
    const outro = await divergente();
    expect((await estornar(LOJAS.aurora, outro.pedido.id, pagamentoId)).statusCode).toBe(404);
    expect((await estornar(LOJAS.aurora, randomUUID(), pagamentoId)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: rotaEstorno(pedido.id, 'nao-e-uuid'),
          headers: comoLojista(LOJAS.aurora.dono.id, aurora.id),
        })
      ).statusCode,
    ).toBe(400);
    expect((await pagamentoDo(aurora.id, pagamentoId)).estorno_estado).toBeNull();
  });

  it('isolamento: o dono da Brisa não estorna pagamento da Aurora, nem com os ids', async () => {
    const { pedido, pagamentoId } = await divergente();
    // Na própria loja (x-loja da Brisa), o pedido da Aurora não existe.
    expect((await estornar(LOJAS.brisa, pedido.id, pagamentoId)).statusCode).toBe(404);
    // Apontando a Aurora no cabeçalho, o dono da Brisa não é membro dela.
    const alheio = await app.inject({
      method: 'POST',
      url: rotaEstorno(pedido.id, pagamentoId),
      headers: comoLojista(LOJAS.brisa.dono.id, aurora.id),
    });
    expect(alheio.statusCode).toBe(403);
    expect((await pagamentoDo(aurora.id, pagamentoId)).estorno_estado).toBeNull();
    // E o pedido da Aurora não aparece entre os "a devolver" da Brisa.
    expect((await aDevolver(LOJAS.brisa)).map((p) => p.id)).not.toContain(pedido.id);
  });

  it('falha não repetível vira falhou com o código; o dono tenta de novo e conclui', async () => {
    const { pedido, pagamentoId, idExterno } = await divergente();
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    // A cobrança deixa de estar paga no provedor (estorno recusado).
    await consultar(
      aurora.id,
      "update cobrancas_falsas set status = 'pendente', pago_em = null where id_externo = $1",
      [idExterno],
    );
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('falhou');
    expect(await pagamentoDo(aurora.id, pagamentoId)).toMatchObject({
      status: 'aprovado',
      estorno_estado: 'falhou',
      estorno_erro_codigo: 'nao_estornavel',
    });
    const falhou = (await detalhe(LOJAS.aurora, pedido.id)).pagamentos[0]!;
    expect(falhou).toMatchObject({
      estorno: { estado: 'falhou', erroCodigo: 'nao_estornavel' },
      estornavel: true,
    });

    // Um aviso ao lojista por tentativa (etapa 6, fatia 4b), só com ids.
    const dados = { pagamentoId, pedidoId: pedido.id };
    const falhas = async () =>
      (await eventosDe(aurora.id, EVENTO_ESTORNO_FALHOU, pagamentoId)).map((e) => e.dados);
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('ignorado');
    expect(await falhas()).toEqual([dados]);
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('falhou');
    expect(await falhas()).toEqual([dados, dados]);

    await consultar(
      aurora.id,
      "update cobrancas_falsas set status = 'pago', pago_em = now() where id_externo = $1",
      [idExterno],
    );
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    expect(await eventosDe(aurora.id, EVENTO_ESTORNO_SOLICITADO, pagamentoId)).toHaveLength(3);
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('concluido');
    expect(await falhas()).toHaveLength(2);
    expect(await pagamentoDo(aurora.id, pagamentoId)).toMatchObject({
      status: 'estornado',
      estorno_estado: 'concluido',
      estorno_erro_codigo: null,
    });
    expect((await auditoria(aurora.id, pagamentoId)).map((r) => r.acao)).toEqual([
      'pagamento.estorno_solicitado',
      'pagamento.estorno_falhou',
      'pagamento.estorno_solicitado',
      'pagamento.estorno_falhou',
      'pagamento.estorno_solicitado',
      'pagamento.estornado',
    ]);
  });

  it('a transação da falha volta: nem o estado nem o evento ficam', async () => {
    const { pedido, pagamentoId } = await divergente();
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    const real = app.get(BancoLoja);
    let transacoes = 0;
    const instavel = {
      transacao: (fn: Parameters<BancoLoja['transacao']>[0]) =>
        real.transacao(async (tx) => {
          const resultado = await fn(tx);
          // 1ª: leitura. 2ª: a gravação da falha, que cai antes do commit.
          if (++transacoes === 2) throw new Error('conexão caiu');
          return resultado;
        }),
    } as unknown as BancoLoja;
    const recusado: ProvedorPagamento = {
      ...provedorLento(),
      estornar: () =>
        Promise.reject(new ErroProvedorPagamento('estorno_recusado', 'Recusado.', false)),
    };
    const servico = new EstornoPagamentoService(
      instavel,
      contexto,
      resolvedorCom(recusado),
      app.get<Redis>(REDIS),
    );
    await expect(processarEstorno(aurora.id, pagamentoId, servico)).rejects.toThrow('conexão caiu');
    expect((await pagamentoDo(aurora.id, pagamentoId)).estorno_estado).toBe('solicitado');
    expect(await eventosDe(aurora.id, EVENTO_ESTORNO_FALHOU, pagamentoId)).toEqual([]);
    expect(await processarEstorno(aurora.id, pagamentoId, servico)).toBe('falhou');
    expect(await eventosDe(aurora.id, EVENTO_ESTORNO_FALHOU, pagamentoId)).toHaveLength(1);
  });
});

describe('confirmação do estorno em andamento', () => {
  const lento = () => {
    const resolvedor = resolvedorCom(provedorLento());
    return {
      estornos: new EstornoPagamentoService(
        app.get(BancoLoja),
        contexto,
        resolvedor,
        app.get<Redis>(REDIS),
      ),
      confirmacao: new ConfirmacaoPagamentoService(
        app.get(BancoLoja),
        pedidosService,
        resolvedor,
        contexto,
      ),
    };
  };

  it('em andamento no provedor: fica solicitado; a notificação de estornado conclui', async () => {
    const { pedido, pagamentoId, idExterno } = await divergente();
    const servicos = lento();
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    expect(await processarEstorno(aurora.id, pagamentoId, servicos.estornos)).toBe('solicitado');
    expect((await pagamentoDo(aurora.id, pagamentoId)).estorno_estado).toBe('solicitado');
    // Webhook de pagamento repetido com o estorno em andamento: nada muda.
    expect(await confirmar(aurora.id, idExterno, servicos.confirmacao)).toBe('ja_aprovado');

    await concluirNoProvedor(aurora.id, idExterno);
    expect(await confirmar(aurora.id, idExterno, servicos.confirmacao)).toBe('estornado');
    expect(await confirmar(aurora.id, idExterno, servicos.confirmacao)).toBe('ignorado');
    expect(await pagamentoDo(aurora.id, pagamentoId)).toMatchObject({
      status: 'estornado',
      estorno_estado: 'concluido',
    });
    expect(await eventosDe(aurora.id, 'pagamento.estornado', pagamentoId)).toHaveLength(1);
  });

  it('estornada no provedor sem estorno pedido aqui: estorno feito no provedor (fatia 6a)', async () => {
    const { pagamentoId, idExterno } = await divergente();
    await concluirNoProvedor(aurora.id, idExterno);
    expect(await confirmar(aurora.id, idExterno)).toBe('estornado_fora');
    expect(await confirmar(aurora.id, idExterno)).toBe('ignorado');
    expect(await pagamentoDo(aurora.id, pagamentoId)).toMatchObject({
      status: 'estornado',
      estorno_estado: null,
    });
    const eventos = await eventosDe(aurora.id, 'pagamento.estornado', pagamentoId);
    expect(eventos).toHaveLength(1);
    expect(eventos[0]!.dados).toMatchObject({ pagamentoId, origem: 'provedor' });
  });

  it('reconsulta (webhook perdido): conclui sem webhook; paga sem estorno vira estorno_nao_confirmado', async () => {
    const varredor = new VarredorPedidos(pool);
    const servicos = lento();
    const atrasar = (pagamentoId: string) =>
      consultar(
        aurora.id,
        "update pagamentos set estorno_solicitado_em = now() - interval '20 minutes' where id = $1",
        [pagamentoId],
      );

    // Estorno pedido e concluído no provedor, sem webhook.
    const concluido = await divergente();
    expect(
      (await estornar(LOJAS.aurora, concluido.pedido.id, concluido.pagamentoId)).statusCode,
    ).toBe(202);
    expect(await processarEstorno(aurora.id, concluido.pagamentoId, servicos.estornos)).toBe(
      'solicitado',
    );
    // Antes de 15 min, a reconsulta não age (nem aparece na varredura).
    expect(
      await comoJob(aurora.id, () => servicos.estornos.reconsultar(concluido.pagamentoId)),
    ).toBe('ignorado');
    expect((await varredor.estornosAReconsultar(1000)).map((e) => e.pagamentoId)).not.toContain(
      concluido.pagamentoId,
    );
    await atrasar(concluido.pagamentoId);
    expect(await varredor.estornosAReconsultar(1000)).toContainEqual({
      tenantId: aurora.id,
      pagamentoId: concluido.pagamentoId,
    });
    // Ainda em andamento no provedor: continua solicitado.
    expect(
      await comoJob(aurora.id, () => servicos.estornos.reconsultar(concluido.pagamentoId)),
    ).toBe('solicitado');
    await concluirNoProvedor(aurora.id, concluido.idExterno);
    expect(
      await comoJob(aurora.id, () => servicos.estornos.reconsultar(concluido.pagamentoId)),
    ).toBe('concluido');
    expect((await pagamentoDo(aurora.id, concluido.pagamentoId)).status).toBe('estornado');

    // Estorno que o provedor não registrou (pago, sem estorno em andamento): falhou.
    const perdido = await divergente();
    expect((await estornar(LOJAS.aurora, perdido.pedido.id, perdido.pagamentoId)).statusCode).toBe(
      202,
    );
    await atrasar(perdido.pagamentoId);
    const semRegistro = new EstornoPagamentoService(
      app.get(BancoLoja),
      contexto,
      resolvedorCom(provedor),
      app.get<Redis>(REDIS),
    );
    expect(await comoJob(aurora.id, () => semRegistro.reconsultar(perdido.pagamentoId))).toBe(
      'falhou',
    );
    expect(await pagamentoDo(aurora.id, perdido.pagamentoId)).toMatchObject({
      estorno_estado: 'falhou',
      estorno_erro_codigo: 'estorno_nao_confirmado',
    });
  });

  it('isolamento: a reconsulta no contexto da Brisa não vê o estorno da Aurora', async () => {
    const { pedido, pagamentoId } = await divergente();
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    await consultar(
      aurora.id,
      "update pagamentos set estorno_solicitado_em = now() - interval '20 minutes' where id = $1",
      [pagamentoId],
    );
    expect(await comoJob(brisa.id, () => estornos.reconsultar(pagamentoId))).toBe('ignorado');
    expect(await comoJob(brisa.id, () => estornos.processar(pagamentoId))).toBe('ignorado');
    expect((await pagamentoDo(aurora.id, pagamentoId)).estorno_estado).toBe('solicitado');
  });
});

describe('concorrência e eventos antigos (revisão da 5a, I3)', () => {
  it('evento de um pedido de estorno anterior (outra marca) não age sobre o pedido atual', async () => {
    const { pedido, pagamentoId } = await divergente();
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    const [evento] = await eventosDe(aurora.id, EVENTO_ESTORNO_SOLICITADO, pagamentoId);
    expect(Object.keys(evento!.dados).sort()).toEqual(['marca', 'pagamentoId']);
    expect(
      await comoJob(aurora.id, () => estornos.processar(pagamentoId, '2000-01-01 00:00:00+00')),
    ).toBe('ignorado');
    expect((await pagamentoDo(aurora.id, pagamentoId)).estorno_estado).toBe('solicitado');
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('concluido');
  });

  it('com a trava do pagamento ocupada por outro worker: erro repetível, nada chamado', async () => {
    const { pedido, pagamentoId } = await divergente();
    expect((await estornar(LOJAS.aurora, pedido.id, pagamentoId)).statusCode).toBe(202);
    const redis = app.get<Redis>(REDIS);
    const trava = chaveRedisDaLoja(aurora.id, 'estorno-trava', pagamentoId);
    await redis.set(trava, 'outro-worker', 'PX', 60_000);
    try {
      const erro = await processarEstorno(aurora.id, pagamentoId).catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroProvedorPagamento);
      expect(erro).toMatchObject({ codigo: 'estorno_concorrente', repetivel: true });
      expect((await pagamentoDo(aurora.id, pagamentoId)).estorno_estado).toBe('solicitado');
    } finally {
      await redis.del(trava);
    }
    expect(await processarEstorno(aurora.id, pagamentoId)).toBe('concluido');
    // A trava é solta depois de cada chamada.
    expect(await redis.exists(trava)).toBe(0);
  });
});
