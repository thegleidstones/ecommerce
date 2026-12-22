import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  checkoutConflitoSchema,
  pedidoRespostaSchema,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import { type Queue, UnrecoverableError } from 'bullmq';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { PublicadorOutbox } from '../../src/infra/banco/publicador-outbox.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { DadosJobEvento } from '../../src/infra/filas/filas.js';
import { FILA_EVENTOS } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import {
  CobrancaPedidoConsumidor,
  FOLGA_PIX_MS,
} from '../../src/modules/pagamentos/cobranca-pedido.consumidor.js';
import {
  PREFIXO_PIX_FALSO,
  ProvedorPagamentoFalso,
} from '../../src/modules/pagamentos/provedor-pagamento-falso.js';
import {
  ErroProvedorPagamento,
  type NovaCobranca,
  type ProvedorPagamento,
} from '../../src/modules/pagamentos/provedor-pagamento.js';
import { PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { resolvedorCom } from '../apoio/pagamentos.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Cobrança Pix com o provedor falso (etapa 4b, fatia 4a; decisão 0006).
const { aurora, brisa } = SEMENTE.lojas;
const FRETE = 2000;
const PRECO = 5000;
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };

let app: NestFastifyApplication;
let pool: pg.Pool;
let banco: BancoLoja;
let contexto: ContextoRequisicao;
let provedor: ProvedorPagamentoFalso;
let consumidor: CobrancaPedidoConsumidor;

const novoToken = () => randomBytes(32).toString('base64url');

/** CPF válido ao acaso: o teto por CPF fica no Redis, que sobrevive entre execuções. */
function novoCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return d.join('');
}

function corpoCheckout(total: number, metodoPagamento = 'pix') {
  return {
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
    metodoPagamento,
    totalEsperadoCentavos: total,
  };
}

let momento = Date.now();

function chamar(
  metodo: 'GET' | 'POST',
  caminho: string,
  corpo: unknown,
  { host, token, chave }: { host: string; token?: string; chave?: string },
) {
  const texto = corpo === undefined ? undefined : JSON.stringify(corpo);
  momento = Math.max(Date.now(), momento + 1);
  return app.inject({
    method: metodo,
    url: caminho,
    headers: {
      ...comoVitrine(host, metodo, caminho, {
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

const LOJAS = {
  aurora: { id: aurora.id, host: hostDaLoja(aurora.subdominio), dono: SEMENTE.lojistas.donoAurora },
  brisa: { id: brisa.id, host: hostDaLoja(brisa.subdominio), dono: SEMENTE.lojistas.donoBrisa },
};
type Loja = (typeof LOJAS)[keyof typeof LOJAS];

async function carrinhoComProduto(loja: Loja): Promise<string> {
  const produto = await app.inject({
    method: 'POST',
    url: '/painel/produtos',
    headers: comoLojista(loja.dono.id, loja.id),
    payload: {
      nome: `Pix ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ custoCentavos: 1000, ...MEDIDAS, precoCentavos: PRECO, estoqueInicial: 5 }],
    },
  });
  expect(produto.statusCode, produto.body).toBe(201);
  const variacaoId = produtoPainelRespostaSchema.parse(produto.json()).variacoes[0]!.id;
  const token = novoToken();
  const item = await chamar(
    'POST',
    '/vitrine/carrinho/itens',
    { variacaoId, quantidade: 1 },
    { host: loja.host, token },
  );
  expect(item.statusCode, item.body).toBe(200);
  return token;
}

/** Pedido Pix (ou com cartão) criado pelo checkout da vitrine. */
async function pedidoPix(loja: Loja = LOJAS.aurora, metodo: 'pix' | 'cartao' = 'pix') {
  const token = await carrinhoComProduto(loja);
  const resposta = await chamar('POST', '/vitrine/checkout', corpoCheckout(PRECO + FRETE, metodo), {
    host: loja.host,
    token,
    chave: randomUUID(),
  });
  expect(resposta.statusCode, resposta.body).toBe(201);
  return { pedido: pedidoRespostaSchema.parse(resposta.json()), token, loja };
}

const eventoCriado = (tenantId: string, pedidoId: string): DadosJobEvento => ({
  tenantId,
  eventoId: randomUUID(),
  tipo: 'pedido.criado',
  agregadoId: pedidoId,
  dados: { pedidoId },
});

/** Entrega o evento ao consumidor como o despachante faria (contexto da loja do job). */
const entregar = (evento: DadosJobEvento, alvo: CobrancaPedidoConsumidor = consumidor) =>
  executarJobDaLoja(contexto, evento, evento.eventoId, () => alvo.tratar(evento));

const consultar = <T extends pg.QueryResultRow>(loja: string, sql: string, params: unknown[]) =>
  naLoja(pool, loja, async (c) => (await c.query<T>(sql, params)).rows);

const pagamentosDo = (loja: string, pedidoId: string) =>
  consultar<{
    status: string;
    id_externo: string | null;
    pix_copia_cola: string | null;
    url_pagamento: string | null;
    metodo: string;
    expira_em: Date | null;
    valor_centavos: number;
    provedor: string;
  }>(
    loja,
    `select status, id_externo, pix_copia_cola, url_pagamento, metodo, expira_em, valor_centavos, provedor
     from pagamentos where pedido_id = $1`,
    [pedidoId],
  );

const eventosPagamentoDo = (loja: string, pedidoId: string) =>
  consultar<{ dados: Record<string, unknown> }>(
    loja,
    "select dados from outbox_eventos where tipo = 'pagamento.criado' and dados->>'pedidoId' = $1",
    [pedidoId],
  );

const cobrancasFalsasCom = (loja: string, idExterno: string) =>
  consultar(loja, 'select 1 from cobrancas_falsas where id_externo = $1', [idExterno]);

beforeAll(async () => {
  app = await criarApp();
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 4 });
  banco = app.get(BancoLoja);
  contexto = app.get(ContextoRequisicao);
  provedor = new ProvedorPagamentoFalso(banco, contexto, { CHAVE_HMAC: process.env.CHAVE_HMAC });
  consumidor = new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(provedor));
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('cobrança Pix (consumidor de pedido.criado)', () => {
  it('cria o pagamento com o Pix do provedor, o prazo do pedido e o evento pagamento.criado', async () => {
    const { pedido } = await pedidoPix();
    await entregar(eventoCriado(aurora.id, pedido.id));

    const [pagamento, ...outros] = await pagamentosDo(aurora.id, pedido.id);
    expect(outros).toHaveLength(0);
    expect(pagamento).toMatchObject({
      status: 'pendente',
      provedor: 'falso',
      valor_centavos: pedido.totalCentavos,
    });
    expect(pagamento!.id_externo).toMatch(/^falso_/);
    expect(pagamento!.pix_copia_cola!.startsWith(PREFIXO_PIX_FALSO)).toBe(true);
    // O Pix vence antes da reserva, com folga.
    expect(pagamento!.expira_em!.getTime()).toBe(Date.parse(pedido.expiraEm) - FOLGA_PIX_MS);

    const eventos = await eventosPagamentoDo(aurora.id, pedido.id);
    expect(eventos).toHaveLength(1);
    // Só ids e valor: nada de código Pix nem dado pessoal.
    expect(Object.keys(eventos[0]!.dados).sort()).toEqual(
      ['metodo', 'pagamentoId', 'pedidoId', 'valorCentavos'].sort(),
    );
  });

  it('GET /vitrine/pedidos/:id traz o pagamento, sem id externo', async () => {
    const { pedido, token, loja } = await pedidoPix();
    expect(pedido.pagamento).toBeNull();
    await entregar(eventoCriado(loja.id, pedido.id));

    const resposta = await chamar('GET', `/vitrine/pedidos/${pedido.id}`, undefined, {
      host: loja.host,
      token,
    });
    expect(resposta.statusCode, resposta.body).toBe(200);
    const lido = pedidoRespostaSchema.parse(resposta.json());
    expect(lido.pagamento).toMatchObject({
      status: 'pendente',
      expiraEm: new Date(Date.parse(pedido.expiraEm) - FOLGA_PIX_MS).toISOString(),
    });
    expect(lido.pagamento!.pixCopiaCola!.startsWith(PREFIXO_PIX_FALSO)).toBe(true);
    expect(resposta.body).not.toContain('"idExterno"');
  });

  it('o evento entregue duas vezes, ou em dois workers ao mesmo tempo, gera uma única cobrança', async () => {
    const { pedido } = await pedidoPix();
    const outroConsumidor = new CobrancaPedidoConsumidor(
      banco,
      contexto,
      resolvedorCom(
        new ProvedorPagamentoFalso(banco, contexto, { CHAVE_HMAC: process.env.CHAVE_HMAC }),
      ),
    );
    await Promise.all([
      entregar(eventoCriado(aurora.id, pedido.id)),
      entregar(eventoCriado(aurora.id, pedido.id), outroConsumidor),
    ]);
    await entregar(eventoCriado(aurora.id, pedido.id));

    const pagamentos = await pagamentosDo(aurora.id, pedido.id);
    expect(pagamentos).toHaveLength(1);
    expect(await cobrancasFalsasCom(aurora.id, pagamentos[0]!.id_externo!)).toHaveLength(1);
    expect(await eventosPagamentoDo(aurora.id, pedido.id)).toHaveLength(1);
  });

  it('pedido expirado ou cancelado não gera cobrança', async () => {
    const pedidos = app.get(PedidosService, { strict: false });
    for (const status of ['expirado', 'cancelado'] as const) {
      const { pedido } = await pedidoPix();
      await executarTransacao(pool, aurora.id, (tx) =>
        pedidos.transicionar(tx, aurora.id, pedido.id, status),
      );
      await entregar(eventoCriado(aurora.id, pedido.id));
      expect(await pagamentosDo(aurora.id, pedido.id), status).toHaveLength(0);
    }
  });

  const provedorQue = (criarCobranca: ProvedorPagamento['criarCobranca']): ProvedorPagamento => ({
    nome: 'falso',
    criarCobranca,
    consultarCobranca: () => Promise.resolve(null),
    validarWebhook: () => null,
    testarConexao: () => Promise.resolve(),
    estornar: () => Promise.resolve('solicitado' as const),
    listarCobrancas: () => Promise.resolve({ cobrancas: [], temMais: false }),
    cancelarCobranca: () => Promise.resolve('inexistente' as const),
  });

  it('a cobrança leva ao provedor o cliente do pedido (nome, CPF e e-mail), sem levá-lo ao evento', async () => {
    const { pedido, loja } = await pedidoPix();
    const recebidas: NovaCobranca[] = [];
    const espiao = provedorQue((dados) => {
      recebidas.push(dados);
      return provedor.criarCobranca(dados);
    });
    await entregar(
      eventoCriado(loja.id, pedido.id),
      new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(espiao)),
    );

    const [doPedido] = await consultar<{ nome: string; cpf: string; email: string }>(
      loja.id,
      'select cliente_nome as nome, cliente_cpf as cpf, cliente_email as email from pedidos where id = $1',
      [pedido.id],
    );
    expect(recebidas).toHaveLength(1);
    expect(recebidas[0]!.cliente).toEqual(doPedido);
    expect(Object.keys(recebidas[0]!.cliente).sort()).toEqual(['cpf', 'email', 'nome']);
    const [evento] = await eventosPagamentoDo(loja.id, pedido.id);
    expect(JSON.stringify(evento!.dados)).not.toContain(doPedido!.cpf);
  });

  it('erro não repetível do provedor cancela o pagamento e vira UnrecoverableError', async () => {
    const { pedido, token, loja } = await pedidoPix();
    const recusa = provedorQue(() =>
      Promise.reject(new ErroProvedorPagamento('recusado', 'Recusado no teste.', false)),
    );
    await expect(
      entregar(
        eventoCriado(aurora.id, pedido.id),
        new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(recusa)),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([
      { status: 'cancelado', id_externo: null, pix_copia_cola: null },
    ]);

    expect(await eventosPagamentoDo(aurora.id, pedido.id)).toHaveLength(0);

    // A página recebe o estado final, sem código.
    const resposta = await chamar('GET', `/vitrine/pedidos/${pedido.id}`, undefined, {
      host: loja.host,
      token,
    });
    expect(pedidoRespostaSchema.parse(resposta.json()).pagamento).toEqual({
      status: 'cancelado',
      pixCopiaCola: null,
      expiraEm: null,
      urlPagamento: null,
      simulavel: false,
    });
  });

  /** Pedido cuja cobrança o provedor recusou em definitivo, e as chaves que o provedor recebeu. */
  async function pedidoRecusado() {
    const criado = await pedidoPix();
    const chaves: string[] = [];
    const recusa = new CobrancaPedidoConsumidor(
      banco,
      contexto,
      resolvedorCom(
        provedorQue((dados) => {
          chaves.push(dados.chaveIdempotencia);
          return Promise.reject(
            new ErroProvedorPagamento('credenciais_invalidas', 'Recusado no teste.', false),
          );
        }),
      ),
    );
    await expect(
      entregar(eventoCriado(aurora.id, criado.pedido.id), recusa),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    return { ...criado, recusa, chaves };
  }

  it('reenvio de cobrança recusada: cobra o mesmo pagamento, com a mesma chave, uma vez só', async () => {
    const { pedido, token, loja, chaves } = await pedidoRecusado();
    const espiao = provedorQue((dados) => {
      chaves.push(dados.chaveIdempotencia);
      return provedor.criarCobranca(dados);
    });
    const corrigido = () => new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(espiao));
    // Dois workers ao mesmo tempo e mais uma entrega depois.
    await Promise.all([
      entregar(eventoCriado(aurora.id, pedido.id), corrigido()),
      entregar(eventoCriado(aurora.id, pedido.id), corrigido()),
    ]);
    await entregar(eventoCriado(aurora.id, pedido.id), corrigido());

    const pagamentos = await pagamentosDo(aurora.id, pedido.id);
    expect(pagamentos).toHaveLength(1);
    expect(pagamentos[0]).toMatchObject({ status: 'pendente' });
    expect(await cobrancasFalsasCom(aurora.id, pagamentos[0]!.id_externo!)).toHaveLength(1);
    expect(new Set(chaves).size).toBe(1);
    expect(await eventosPagamentoDo(aurora.id, pedido.id)).toHaveLength(1);

    const resposta = await chamar('GET', `/vitrine/pedidos/${pedido.id}`, undefined, {
      host: loja.host,
      token,
    });
    const { pagamento } = pedidoRespostaSchema.parse(resposta.json());
    expect(pagamento!.pixCopiaCola!.startsWith(PREFIXO_PIX_FALSO)).toBe(true);
  });

  it('reenvio com a causa ainda presente falha de novo e volta a cancelar o pagamento', async () => {
    const { pedido, recusa, chaves } = await pedidoRecusado();
    await expect(entregar(eventoCriado(aurora.id, pedido.id), recusa)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(chaves).toHaveLength(2);
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([
      { status: 'cancelado', id_externo: null },
    ]);
  });

  it('pagamento cancelado durante a criação da cobrança: falha repetível, e a repetição o recupera', async () => {
    const { pedido } = await pedidoPix();
    const atropelado = provedorQue(async (dados) => {
      const criada = await provedor.criarCobranca(dados);
      await naLoja(pool, aurora.id, (c) =>
        c.query("update pagamentos set status = 'cancelado' where pedido_id = $1", [pedido.id]),
      );
      return criada;
    });
    const erro = await entregar(
      eventoCriado(aurora.id, pedido.id),
      new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(atropelado)),
    ).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(UnrecoverableError);

    await entregar(eventoCriado(aurora.id, pedido.id));
    const pagamentos = await pagamentosDo(aurora.id, pedido.id);
    expect(pagamentos).toMatchObject([{ status: 'pendente' }]);
    expect(await cobrancasFalsasCom(aurora.id, pagamentos[0]!.id_externo!)).toHaveLength(1);
  });

  it('reenvio com a loja sem integração ativa não reabre o pagamento', async () => {
    const { pedido } = await pedidoRecusado();
    await expect(
      entregar(
        eventoCriado(aurora.id, pedido.id),
        new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(null)),
      ),
    ).rejects.toThrow('provedor_pagamento:sem_integracao');
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([{ status: 'cancelado' }]);
  });

  it('reenvio depois de o pedido expirar não cobra', async () => {
    const { pedido } = await pedidoRecusado();
    const pedidos = app.get(PedidosService, { strict: false });
    await executarTransacao(pool, aurora.id, (tx) =>
      pedidos.transicionar(tx, aurora.id, pedido.id, 'expirado'),
    );
    await entregar(eventoCriado(aurora.id, pedido.id));
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([
      { status: 'cancelado', id_externo: null },
    ]);
  });

  it('pagamento cancelado que já tem cobrança no provedor não é reaberto', async () => {
    const { pedido } = await pedidoPix();
    await entregar(eventoCriado(aurora.id, pedido.id));
    await naLoja(pool, aurora.id, (c) =>
      c.query("update pagamentos set status = 'cancelado' where pedido_id = $1", [pedido.id]),
    );
    await entregar(eventoCriado(aurora.id, pedido.id));
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([{ status: 'cancelado' }]);
  });

  it('erro repetível do provedor deixa o pagamento pendente; a entrega seguinte conclui a mesma cobrança', async () => {
    const { pedido } = await pedidoPix();
    const fora = provedorQue(() =>
      Promise.reject(new ErroProvedorPagamento('indisponivel', 'Fora do ar no teste.', true)),
    );
    await expect(
      entregar(
        eventoCriado(aurora.id, pedido.id),
        new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(fora)),
      ),
    ).rejects.toBeInstanceOf(ErroProvedorPagamento);
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([
      { status: 'pendente', id_externo: null },
    ]);

    await entregar(eventoCriado(aurora.id, pedido.id));
    const pagamentos = await pagamentosDo(aurora.id, pedido.id);
    expect(pagamentos).toHaveLength(1);
    expect(pagamentos[0]!.id_externo).toMatch(/^falso_/);
  });

  it('código Pix fora do formato não é gravado: o pagamento é cancelado', async () => {
    const { pedido } = await pedidoPix();
    const invalido = provedorQue(() =>
      Promise.resolve({
        idExterno: 'falso_x',
        status: 'pendente',
        pixCopiaCola: '<b>\nx</b>',
        urlPagamento: null,
      }),
    );
    await expect(
      entregar(
        eventoCriado(aurora.id, pedido.id),
        new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(invalido)),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([
      { status: 'cancelado', id_externo: null, pix_copia_cola: null },
    ]);
  });

  it('provedor real com código que não é BR Code válido: o pagamento é cancelado', async () => {
    const { pedido } = await pedidoPix();
    // Passa no formato do contrato (ASCII), mas não é um BR Code (sem CRC nem campos EMV).
    const real: ProvedorPagamento = {
      ...provedorQue(() =>
        Promise.resolve({
          idExterno: `real_${randomUUID()}`,
          status: 'pendente',
          pixCopiaCola: `${PREFIXO_PIX_FALSO}.codigo.7000`,
          urlPagamento: null,
        }),
      ),
      nome: 'real',
    };
    await expect(
      entregar(
        eventoCriado(aurora.id, pedido.id),
        new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(real)),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await pagamentosDo(aurora.id, pedido.id)).toMatchObject([
      { status: 'cancelado', id_externo: null, pix_copia_cola: null, provedor: 'real' },
    ]);
  });

  it('isolamento: com a loja A, o consumidor e o provedor não enxergam o pedido nem a cobrança da B', async () => {
    const { pedido: pedidoB } = await pedidoPix(LOJAS.brisa);
    // Evento com a loja A e o pedido da B: o pedido não existe sob o RLS da A.
    await entregar(eventoCriado(aurora.id, pedidoB.id));
    expect(await pagamentosDo(brisa.id, pedidoB.id)).toHaveLength(0);

    await entregar(eventoCriado(brisa.id, pedidoB.id));
    const [pagamentoB] = await pagamentosDo(brisa.id, pedidoB.id);
    expect(pagamentoB!.id_externo).toBeTruthy();
    expect(await pagamentosDo(aurora.id, pedidoB.id)).toHaveLength(0);
    expect(await cobrancasFalsasCom(aurora.id, pagamentoB!.id_externo!)).toHaveLength(0);
    const naA = await executarJobDaLoja(contexto, { tenantId: aurora.id }, null, () =>
      provedor.consultarCobranca(pagamentoB!.id_externo!),
    );
    expect(naA).toBeNull();
    const naB = await executarJobDaLoja(contexto, { tenantId: brisa.id }, null, () =>
      provedor.consultarCobranca(pagamentoB!.id_externo!),
    );
    expect(naB).toMatchObject({ status: 'pendente', tenantId: brisa.id });
  });
});

describe('cartão com o provedor falso (etapa 5, fatia 4a)', () => {
  it('cobrança sem código nem página; simulável pela loja; o evento leva o método', async () => {
    const { pedido, token, loja } = await pedidoPix(LOJAS.aurora, 'cartao');
    await entregar(eventoCriado(loja.id, pedido.id));
    const [pagamento] = await pagamentosDo(loja.id, pedido.id);
    expect(pagamento).toMatchObject({
      status: 'pendente',
      metodo: 'cartao',
      pix_copia_cola: null,
      url_pagamento: null,
      provedor: 'falso',
    });
    // Sem folga no cartão: a cobrança vale até o fim da reserva.
    expect(pagamento!.expira_em!.toISOString()).toBe(pedido.expiraEm);
    expect(pagamento!.id_externo).toMatch(/^falso_/);
    expect(await cobrancasFalsasCom(loja.id, pagamento!.id_externo!)).toHaveLength(1);

    const resposta = await chamar('GET', `/vitrine/pedidos/${pedido.id}`, undefined, {
      host: loja.host,
      token,
    });
    expect(pedidoRespostaSchema.parse(resposta.json()).pagamento).toMatchObject({
      status: 'pendente',
      pixCopiaCola: null,
      urlPagamento: null,
      simulavel: true,
    });
    expect((await eventosPagamentoDo(loja.id, pedido.id))[0]!.dados).toMatchObject({
      metodo: 'cartao',
    });
  });
});

describe('cartão: fatura que chega depois de o pedido expirar (M1 da revisão da 4a)', () => {
  it('grava o id sem a página, cancela a fatura no provedor e o pagamento fica cancelado', async () => {
    const { pedido, token, loja } = await pedidoPix(LOJAS.aurora, 'cartao');
    const pedidos = app.get(PedidosService, { strict: false });
    // O pedido expira enquanto o provedor responde.
    const lento: ProvedorPagamento = {
      nome: 'falso',
      criarCobranca: async (dados) => {
        const criada = await provedor.criarCobranca(dados);
        await executarTransacao(pool, loja.id, (tx) =>
          pedidos.transicionar(tx, loja.id, pedido.id, 'expirado'),
        );
        return criada;
      },
      consultarCobranca: (id) => provedor.consultarCobranca(id),
      cancelarCobranca: (id) => provedor.cancelarCobranca(id),
      validarWebhook: () => null,
      testarConexao: () => Promise.resolve(),
      estornar: () => Promise.resolve('solicitado' as const),
      listarCobrancas: () => Promise.resolve({ cobrancas: [], temMais: false }),
    };
    await entregar(
      eventoCriado(loja.id, pedido.id),
      new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(lento)),
    );
    const [pagamento] = await pagamentosDo(loja.id, pedido.id);
    expect(pagamento).toMatchObject({ status: 'cancelado', url_pagamento: null });
    expect(pagamento!.id_externo).toMatch(/^falso_/);
    const [falsa] = await consultar<{ status: string }>(
      loja.id,
      'select status from cobrancas_falsas where id_externo = $1',
      [pagamento!.id_externo],
    );
    expect(falsa!.status).toBe('cancelado');
    const resposta = await chamar('GET', `/vitrine/pedidos/${pedido.id}`, undefined, {
      host: loja.host,
      token,
    });
    expect(pedidoRespostaSchema.parse(resposta.json()).pagamento).toMatchObject({
      status: 'cancelado',
      urlPagamento: null,
      simulavel: false,
    });
  });
});

describe('checkout: forma de pagamento aceita pela integração', () => {
  it('cartão na loja que só aceita Pix responde 409 metodo_indisponivel e não cria pedido', async () => {
    const token = await carrinhoComProduto(LOJAS.brisa);
    const resposta = await chamar(
      'POST',
      '/vitrine/checkout',
      corpoCheckout(PRECO + FRETE, 'cartao'),
      { host: LOJAS.brisa.host, token, chave: randomUUID() },
    );
    expect(resposta.statusCode, resposta.body).toBe(409);
    expect(checkoutConflitoSchema.parse(resposta.json())).toEqual({
      motivo: 'metodo_indisponivel',
    });
    const carrinho = await chamar('GET', '/vitrine/carrinho', undefined, {
      host: LOJAS.brisa.host,
      token,
    });
    expect(carrinho.json<{ itens: unknown[] }>().itens).toHaveLength(1);
  });
});

describe('worker: checkout → outbox → fila → cobrança', () => {
  let worker: INestApplicationContext;

  beforeAll(async () => {
    const configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
    const modulo = await Test.createTestingModule({
      imports: [WorkerModule.registrar(configuracao)],
    }).compile();
    modulo.useLogger(false);
    worker = await modulo.init();
  });

  afterAll(async () => {
    await worker?.close();
  });

  it('o pedido criado pelo checkout ganha o Pix depois do publicador e do consumidor', async () => {
    const { pedido } = await pedidoPix();
    await worker.get<symbol, Queue>(FILA_EVENTOS).waitUntilReady();
    const publicador = worker.get(PublicadorOutbox);
    while ((await publicador.publicarLote()) > 0) {
      /* até não sobrar pendente */
    }

    const limite = Date.now() + 15_000;
    for (;;) {
      const [pagamento] = await pagamentosDo(aurora.id, pedido.id);
      if (pagamento?.pix_copia_cola) break;
      if (Date.now() > limite) throw new Error('cobrança não criada a tempo');
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(await eventosPagamentoDo(aurora.id, pedido.id)).toHaveLength(1);
  });
});
