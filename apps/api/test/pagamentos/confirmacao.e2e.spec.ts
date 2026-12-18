import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  pedidoRespostaSchema,
  produtoPainelRespostaSchema,
  simulacaoPagamentoConflitoSchema,
} from '@ecommerce/contratos';
import { UnrecoverableError } from 'bullmq';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { carregarConfiguracao, type Configuracao } from '../../src/config/configuracao.js';
import { LimitesService } from '../../src/infra/auth/limites.service.js';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { DadosJobEvento } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { CobrancaPedidoConsumidor } from '../../src/modules/pagamentos/cobranca-pedido.consumidor.js';
import { ConfirmacaoPagamentoConsumidor } from '../../src/modules/pagamentos/confirmacao-pagamento.consumidor.js';
import { ConfirmacaoPagamentoService } from '../../src/modules/pagamentos/confirmacao-pagamento.service.js';
import {
  assinarWebhookFalso,
  CABECALHO_ASSINATURA_FALSO,
  chaveWebhookFalso,
  EVENTO_WEBHOOK_FALSO_PENDENTE,
  JANELA_WEBHOOK_FALSO_S,
  ProvedorPagamentoFalso,
} from '../../src/modules/pagamentos/provedor-pagamento-falso.js';
import { FabricaPagamentoFalso } from '../../src/modules/pagamentos/fabrica-pagamento-falso.js';
import type { ProvedorPagamento } from '../../src/modules/pagamentos/provedor-pagamento.js';
import { WebhookFalsoConsumidor } from '../../src/modules/pagamentos/webhook-falso.consumidor.js';
import { ResolvedorProvedorPagamento } from '../../src/modules/pagamentos/resolvedor-provedor-pagamento.js';
import { PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { resolvedorCom } from '../apoio/pagamentos.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Simulação, webhook e confirmação do pagamento Pix (etapa 4b, fatia 4b; decisão 0006).
const { aurora, brisa } = SEMENTE.lojas;
const FRETE = 2000;
const PRECO = 5000;
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };

let app: NestFastifyApplication;
let pool: pg.Pool;
let banco: BancoLoja;
let contexto: ContextoRequisicao;
let pedidosService: PedidosService;
let provedor: ProvedorPagamentoFalso;
let cobranca: CobrancaPedidoConsumidor;
let confirmacao: ConfirmacaoPagamentoConsumidor;

const chaveWebhook = () => chaveWebhookFalso(process.env.CHAVE_HMAC!);
const novoToken = () => randomBytes(32).toString('base64url');

function novoCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return d.join('');
}

const corpoCheckout = (total: number) => ({
  cliente: { email: 'ana@exemplo.com', nome: 'Ana Souza', cpf: novoCpf(), telefone: '11987654321' },
  endereco: {
    cep: '01310100',
    logradouro: 'Av. Paulista',
    numero: '1000',
    bairro: 'Bela Vista',
    cidade: 'São Paulo',
    uf: 'SP',
  },
  metodoPagamento: 'pix',
  totalEsperadoCentavos: total,
});

let momento = Date.now();

function chamar(
  alvo: NestFastifyApplication,
  metodo: 'GET' | 'POST',
  caminho: string,
  corpo: unknown,
  { host, token, chave, ip }: { host: string; token?: string; chave?: string; ip?: string },
) {
  const texto = corpo === undefined ? undefined : JSON.stringify(corpo);
  momento = Math.max(Date.now(), momento + 1);
  return alvo.inject({
    method: metodo,
    url: caminho,
    headers: {
      ...comoVitrine(host, metodo, caminho, {
        corpo: texto,
        carrinho: token,
        ip: ip ?? ipAleatorio(),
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
      nome: `Pago ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ custoCentavos: 1000, ...MEDIDAS, precoCentavos: PRECO, estoqueInicial: 5 }],
    },
  });
  expect(produto.statusCode, produto.body).toBe(201);
  const variacaoId = produtoPainelRespostaSchema.parse(produto.json()).variacoes[0]!.id;
  const token = novoToken();
  const item = await chamar(
    app,
    'POST',
    '/vitrine/carrinho/itens',
    { variacaoId, quantidade: 1 },
    { host: loja.host, token },
  );
  expect(item.statusCode, item.body).toBe(200);
  return token;
}

const consultar = <T extends pg.QueryResultRow>(loja: string, sql: string, params: unknown[]) =>
  naLoja(pool, loja, async (c) => (await c.query<T>(sql, params)).rows);

const pagamentoDo = async (loja: string, pedidoId: string) =>
  (
    await consultar<{ id: string; status: string; id_externo: string | null }>(
      loja,
      'select id, status, id_externo from pagamentos where pedido_id = $1',
      [pedidoId],
    )
  )[0];

/** Pedido Pix com a cobrança já criada (consumidor de pedido.criado). */
async function pedidoCobrado(loja: Loja = LOJAS.aurora) {
  const token = await carrinhoComProduto(loja);
  const resposta = await chamar(app, 'POST', '/vitrine/checkout', corpoCheckout(PRECO + FRETE), {
    host: loja.host,
    token,
    chave: randomUUID(),
  });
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
  const pagamento = await pagamentoDo(loja.id, pedido.id);
  expect(pagamento?.id_externo).toMatch(/^falso_/);
  return { pedido, token, loja, idExterno: pagamento!.id_externo!, pagamentoId: pagamento!.id };
}

const simular = (
  loja: Loja,
  pedidoId: string,
  token: string,
  alvo: NestFastifyApplication = app,
  ip?: string,
) =>
  chamar(alvo, 'POST', `/vitrine/pedidos/${pedidoId}/simular-pagamento`, undefined, {
    host: loja.host,
    token,
    ip,
  });

const lerPedido = async (loja: Loja, pedidoId: string, token: string) => {
  const resposta = await chamar(app, 'GET', `/vitrine/pedidos/${pedidoId}`, undefined, {
    host: loja.host,
    token,
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return pedidoRespostaSchema.parse(resposta.json());
};

interface LinhaEvento {
  id: string;
  tipo: string;
  agregado_id: string;
  dados: Record<string, unknown>;
}

const eventos = (loja: string, tipo: string, campo: string, valor: string) =>
  consultar<LinhaEvento>(
    loja,
    `select id, tipo, agregado_id, dados from outbox_eventos
     where tipo = $1 and dados->>'${campo}' = $2 order by criado_em, id`,
    [tipo, valor],
  );

const paraJob = (tenantId: string, linha: LinhaEvento): DadosJobEvento => ({
  tenantId,
  eventoId: linha.id,
  tipo: linha.tipo,
  agregadoId: linha.agregado_id,
  dados: linha.dados,
});

/** Envia o webhook falso como o worker faria (corpo exato assinado). */
function enviarWebhook(
  tenantId: string,
  dados: { eventoId: string; idExterno: string },
  opcoes: {
    agora?: number;
    assinatura?: string;
    chave?: Buffer;
    tenantAssinado?: string;
    ip?: string;
    provedor?: string;
  } = {},
) {
  const bruto = JSON.stringify(dados);
  const assinatura =
    opcoes.assinatura ??
    assinarWebhookFalso(
      opcoes.chave ?? chaveWebhook(),
      opcoes.tenantAssinado ?? tenantId,
      Buffer.from(bruto),
      opcoes.agora,
    );
  return app.inject({
    method: 'POST',
    url: `/webhooks/pagamentos/${opcoes.provedor ?? 'falso'}/${tenantId}`,
    headers: { 'content-type': 'application/json', [CABECALHO_ASSINATURA_FALSO]: assinatura },
    payload: bruto,
    // IP próprio por chamada: as falhas de um teste não somam no teto por IP dos outros.
    remoteAddress: opcoes.ip ?? ipAleatorio(),
  });
}

const webhooksCom = (loja: string, eventoExternoId: string) =>
  consultar<{ corpo: Record<string, unknown> }>(
    loja,
    'select corpo from webhooks_recebidos where evento_externo_id = $1',
    [eventoExternoId],
  );

/** Simula pela rota e devolve os dados do webhook que o worker enviaria. */
async function simularEObterWebhook(
  loja: Loja,
  pedidoId: string,
  token: string,
  idExterno: string,
) {
  const resposta = await simular(loja, pedidoId, token);
  expect(resposta.statusCode, resposta.body).toBe(202);
  const [pendente, ...outros] = await eventos(
    loja.id,
    EVENTO_WEBHOOK_FALSO_PENDENTE,
    'idExterno',
    idExterno,
  );
  expect(outros).toHaveLength(0);
  return pendente!.dados as { eventoId: string; idExterno: string };
}

const confirmar = async (tenantId: string, idExterno: string, alvo = confirmacao) => {
  const [notificado] = await eventos(tenantId, 'pagamento.notificado', 'idExterno', idExterno);
  expect(notificado).toBeDefined();
  const job = paraJob(tenantId, notificado!);
  return executarJobDaLoja(contexto, job, job.eventoId, () => alvo.confirmar(job));
};

const expirar = (tenantId: string, pedidoId: string) =>
  executarTransacao(pool, tenantId, (tx) =>
    pedidosService.transicionar(tx, tenantId, pedidoId, 'expirado'),
  );

const cancelar = (tenantId: string, pedidoId: string) =>
  executarTransacao(pool, tenantId, (tx) =>
    pedidosService.transicionar(tx, tenantId, pedidoId, 'cancelado'),
  );

beforeAll(async () => {
  app = await criarApp();
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 4 });
  banco = app.get(BancoLoja);
  contexto = app.get(ContextoRequisicao);
  pedidosService = app.get(PedidosService, { strict: false });
  provedor = app.get(ProvedorPagamentoFalso, { strict: false });
  cobranca = new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(provedor));
  confirmacao = new ConfirmacaoPagamentoConsumidor(
    contexto,
    new ConfirmacaoPagamentoService(banco, pedidosService, resolvedorCom(provedor), contexto),
  );
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('pagamento Pix: simulação → webhook → confirmação', () => {
  it('o pedido fica pago, as reservas baixadas e os eventos no outbox', async () => {
    const { pedido, token, loja, idExterno, pagamentoId } = await pedidoCobrado();
    expect((await lerPedido(loja, pedido.id, token)).pagamento?.simulavel).toBe(true);

    const dados = await simularEObterWebhook(loja, pedido.id, token, idExterno);
    // Só ids no evento.
    expect(Object.keys(dados).sort()).toEqual(['eventoId', 'idExterno']);
    // A simulação não espera o webhook: o pedido continua aguardando.
    expect((await lerPedido(loja, pedido.id, token)).status).toBe('aguardando_pagamento');

    const webhook = await enviarWebhook(loja.id, dados);
    expect(webhook.statusCode, webhook.body).toBe(200);
    expect(await webhooksCom(loja.id, dados.eventoId)).toEqual([
      { corpo: { eventoExternoId: dados.eventoId, idExterno } },
    ]);

    expect(await confirmar(loja.id, idExterno)).toBe('aprovado');

    const lido = await lerPedido(loja, pedido.id, token);
    expect(lido.status).toBe('pago');
    expect(lido.pagamento).toMatchObject({ status: 'aprovado', simulavel: false });
    const reservas = await consultar<{ status: string }>(
      loja.id,
      'select status from reservas_estoque where pedido_id = $1',
      [pedido.id],
    );
    expect(reservas.map((r) => r.status)).toEqual(['baixada']);
    expect(await eventos(loja.id, 'pedido.pago', 'pedidoId', pedido.id)).toHaveLength(1);
    const aprovados = await eventos(loja.id, 'pagamento.aprovado', 'pagamentoId', pagamentoId);
    expect(aprovados).toHaveLength(1);
    expect(Object.keys(aprovados[0]!.dados).sort()).toEqual(
      ['pagamentoId', 'pedidoId', 'valorCentavos'].sort(),
    );
  });

  it('o webhook repetido 5 vezes (em paralelo também) grava uma linha e confirma uma vez', async () => {
    const { pedido, token, loja, idExterno, pagamentoId } = await pedidoCobrado();
    const dados = await simularEObterWebhook(loja, pedido.id, token, idExterno);

    const respostas = await Promise.all([1, 2, 3].map(() => enviarWebhook(loja.id, dados)));
    respostas.push(await enviarWebhook(loja.id, dados), await enviarWebhook(loja.id, dados));
    expect(respostas.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(await webhooksCom(loja.id, dados.eventoId)).toHaveLength(1);
    expect(await eventos(loja.id, 'pagamento.notificado', 'idExterno', idExterno)).toHaveLength(1);

    const desfechos = await Promise.all([
      confirmar(loja.id, idExterno),
      confirmar(loja.id, idExterno),
    ]);
    expect(desfechos.sort()).toEqual(['aprovado', 'ja_aprovado']);
    expect(await confirmar(loja.id, idExterno)).toBe('ja_aprovado');
    expect(await eventos(loja.id, 'pagamento.aprovado', 'pagamentoId', pagamentoId)).toHaveLength(
      1,
    );
    expect(await eventos(loja.id, 'pedido.pago', 'pedidoId', pedido.id)).toHaveLength(1);
  });

  it('assinatura inválida, carimbo vencido ou outra chave dão 401 sem gravar', async () => {
    const dados = { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` };
    const vencido = Date.now() - (JANELA_WEBHOOK_FALSO_S + 60) * 1000;
    const casos = [
      enviarWebhook(aurora.id, dados, { agora: vencido }),
      enviarWebhook(aurora.id, dados, { chave: Buffer.alloc(32, 7) }),
      enviarWebhook(aurora.id, dados, { assinatura: 't=1,v1=00' }),
      app.inject({
        method: 'POST',
        url: `/webhooks/pagamentos/falso/${aurora.id}`,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify(dados),
        remoteAddress: ipAleatorio(),
      }),
    ];
    for (const resposta of await Promise.all(casos)) {
      expect(resposta.statusCode, resposta.body).toBe(401);
      expect(resposta.body).not.toContain(dados.idExterno);
    }
    expect(await webhooksCom(aurora.id, dados.eventoId)).toHaveLength(0);
  });

  it('loja do caminho inexistente dá 404; tenantId que não é UUID dá 400', async () => {
    const dados = { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` };
    expect((await enviarWebhook(randomUUID(), dados)).statusCode).toBe(404);
    const malformado = await app.inject({
      method: 'POST',
      url: '/webhooks/pagamentos/falso/nao-e-uuid',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
      remoteAddress: ipAleatorio(),
    });
    expect(malformado.statusCode).toBe(400);
  });

  it('provedor fora do contrato dá 404 (sem contar falha nem ler o banco)', async () => {
    const dados = { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` };
    const espiao = vi.spyOn(app.get(ResolvedorProvedorPagamento, { strict: false }), 'daLoja');
    try {
      const resposta = await enviarWebhook(aurora.id, dados, { provedor: 'mercadopago' });
      expect(resposta.statusCode).toBe(404);
      expect(espiao).not.toHaveBeenCalled();
    } finally {
      espiao.mockRestore();
    }
  });

  describe('tetos antes do banco (risco M2 da decisão 0008)', () => {
    it('30 falhas do mesmo IP: o próximo webhook, mesmo válido, é 429 sem consulta ao banco; outro IP segue', async () => {
      const ip = ipAleatorio();
      const dados = { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` };
      // Varredura de lojas (404) e assinaturas erradas (401), as duas contam.
      for (let i = 0; i < 15; i++) {
        expect((await enviarWebhook(randomUUID(), dados, { ip })).statusCode).toBe(404);
        expect(
          (await enviarWebhook(aurora.id, dados, { ip, assinatura: 't=1,v1=00' })).statusCode,
        ).toBe(401);
      }

      const { pedido, token, loja, idExterno } = await pedidoCobrado();
      const valido = await simularEObterWebhook(loja, pedido.id, token, idExterno);
      const espiao = vi.spyOn(app.get(ResolvedorProvedorPagamento, { strict: false }), 'daLoja');
      try {
        const barrado = await enviarWebhook(loja.id, valido, { ip });
        expect(barrado.statusCode, barrado.body).toBe(429);
        expect(espiao).not.toHaveBeenCalled();
      } finally {
        espiao.mockRestore();
      }
      expect(await webhooksCom(loja.id, valido.eventoId)).toHaveLength(0);
      // O provedor legítimo, de outro IP, entrega normalmente.
      expect((await enviarWebhook(loja.id, valido)).statusCode).toBe(200);
    });

    it('webhooks aceitos (inclusive repetidos) não contam como falha', async () => {
      const ip = ipAleatorio();
      const { pedido, token, loja, idExterno } = await pedidoCobrado();
      const valido = await simularEObterWebhook(loja, pedido.id, token, idExterno);
      for (let i = 0; i < 35; i++) {
        expect((await enviarWebhook(loja.id, valido, { ip })).statusCode).toBe(200);
      }
    });

    it('isolamento: a loja inundada por um IP recebe 429; a outra loja, do mesmo IP, não', async () => {
      const ip = ipAleatorio();
      const limites = app.get(LimitesService);
      // Enche o teto da Aurora para esse IP direto no Redis (600 chamadas pela rota seriam lentas).
      // Cada um como webhook aceito (conta e desconta a falha), como faria o provedor legítimo.
      for (let i = 0; i < 600; i++) {
        await limites.antesDoWebhook(aurora.id, ip);
        await limites.webhookAceito(aurora.id, ip);
      }

      const dados = { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` };
      expect((await enviarWebhook(aurora.id, dados, { ip })).statusCode).toBe(429);
      // Na Brisa, do mesmo IP: passa do teto e chega à assinatura (idExterno de outra loja: 200
      // gravado, a confirmação é que recusa) — o que importa é não ser 429.
      expect((await enviarWebhook(brisa.id, dados, { ip })).statusCode).not.toBe(429);
    });
  });

  it('valor divergente no provedor deixa o pedido sem pagar e grava pagamento.divergente', async () => {
    const { pedido, token, loja, idExterno, pagamentoId } = await pedidoCobrado();
    const dados = await simularEObterWebhook(loja, pedido.id, token, idExterno);
    expect((await enviarWebhook(loja.id, dados)).statusCode).toBe(200);

    // O provedor informa outro valor pago.
    const divergente: ProvedorPagamento = {
      nome: provedor.nome,
      criarCobranca: (d) => provedor.criarCobranca(d),
      consultarCobranca: async (id) => {
        const real = await provedor.consultarCobranca(id);
        return real && { ...real, valorCentavos: real.valorCentavos - 1 };
      },
      validarWebhook: () => null,
      testarConexao: () => Promise.resolve(),
      estornar: () => Promise.resolve('solicitado' as const),
      listarCobrancas: () => Promise.resolve({ cobrancas: [], temMais: false }),
      cancelarCobranca: () => Promise.resolve('inexistente' as const),
    };
    const consumidor = new ConfirmacaoPagamentoConsumidor(
      contexto,
      new ConfirmacaoPagamentoService(banco, pedidosService, resolvedorCom(divergente), contexto),
    );
    expect(await confirmar(loja.id, idExterno, consumidor)).toBe('divergente_valor');
    // O dinheiro entrou: o pagamento fica aprovado com a divergência (etapa 5, fatia 5a), e a
    // confirmação repetida não refaz nada.
    expect(await confirmar(loja.id, idExterno, consumidor)).toBe('ja_aprovado');

    expect((await lerPedido(loja, pedido.id, token)).status).toBe('aguardando_pagamento');
    expect((await pagamentoDo(loja.id, pedido.id))!.status).toBe('aprovado');
    const registros = await eventos(loja.id, 'pagamento.divergente', 'pagamentoId', pagamentoId);
    expect(registros).toHaveLength(1);
    expect(registros[0]!.dados).toMatchObject({
      motivo: 'valor',
      valorCentavos: pedido.totalCentavos,
      valorPagoCentavos: pedido.totalCentavos - 1,
    });
  });

  it('pago depois de cancelar: pagamento aprovado, pedido cancelado e pagamento.divergente', async () => {
    const { pedido, token, loja, idExterno, pagamentoId } = await pedidoCobrado();
    const dados = await simularEObterWebhook(loja, pedido.id, token, idExterno);
    await cancelar(loja.id, pedido.id);
    expect((await enviarWebhook(loja.id, dados)).statusCode).toBe(200);

    // Desfecho, não falha: o job conclui e a repetição não refaz nada. (Pago depois de expirar
    // reabre o pedido: test/pedidos/expiracao.e2e.spec.ts.)
    expect(await confirmar(loja.id, idExterno)).toBe('divergente_pedido_encerrado');
    expect(await confirmar(loja.id, idExterno)).toBe('ja_aprovado');

    expect((await lerPedido(loja, pedido.id, token)).status).toBe('cancelado');
    expect((await pagamentoDo(loja.id, pedido.id))!.status).toBe('aprovado');
    const registros = await eventos(loja.id, 'pagamento.divergente', 'pagamentoId', pagamentoId);
    expect(registros.map((r) => r.dados.motivo)).toEqual(['pedido_encerrado']);
    expect(await eventos(loja.id, 'pagamento.aprovado', 'pagamentoId', pagamentoId)).toHaveLength(
      0,
    );
  });

  it('isolamento: webhook com a loja B para uma cobrança da A não confirma nada', async () => {
    const { pedido, token, loja, idExterno } = await pedidoCobrado(LOJAS.aurora);
    const dados = await simularEObterWebhook(loja, pedido.id, token, idExterno);

    // O webhook da A reenviado para o caminho da B: a loja entra na assinatura, então 401.
    expect((await enviarWebhook(brisa.id, dados, { tenantAssinado: aurora.id })).statusCode).toBe(
      401,
    );
    expect(await webhooksCom(brisa.id, dados.eventoId)).toHaveLength(0);

    // Mesmo assinado para a B (defesa em profundidade): gravado na B, mas a consulta na B não
    // encontra a cobrança da A.
    expect((await enviarWebhook(brisa.id, dados)).statusCode).toBe(200);
    expect(await webhooksCom(aurora.id, dados.eventoId)).toHaveLength(0);
    expect(await confirmar(brisa.id, idExterno)).toBe('ignorado');
    expect((await lerPedido(loja, pedido.id, token)).status).toBe('aguardando_pagamento');
    expect(await eventos(brisa.id, 'pagamento.aprovado', 'pedidoId', pedido.id)).toHaveLength(0);
  });
});

describe('POST /vitrine/pedidos/:id/simular-pagamento', () => {
  it('outro carrinho ou pedido inexistente dá 404', async () => {
    const { pedido, loja } = await pedidoCobrado();
    expect((await simular(loja, pedido.id, novoToken())).statusCode).toBe(404);
    expect((await simular(loja, randomUUID(), novoToken())).statusCode).toBe(404);
    // Pedido da A pela loja B.
    const { pedido: daA, token } = await pedidoCobrado();
    expect((await simular(LOJAS.brisa, daA.id, token)).statusCode).toBe(404);
  });

  it('já simulado, já pago ou com o pedido expirado dá 409 nao_simulavel', async () => {
    const conflito = (resposta: Awaited<ReturnType<typeof simular>>) => {
      expect(resposta.statusCode, resposta.body).toBe(409);
      expect(simulacaoPagamentoConflitoSchema.parse(resposta.json())).toEqual({
        motivo: 'nao_simulavel',
      });
    };
    const { pedido, token, loja, idExterno } = await pedidoCobrado();
    const dados = await simularEObterWebhook(loja, pedido.id, token, idExterno);
    conflito(await simular(loja, pedido.id, token));
    expect((await enviarWebhook(loja.id, dados)).statusCode).toBe(200);
    expect(await confirmar(loja.id, idExterno)).toBe('aprovado');
    conflito(await simular(loja, pedido.id, token));

    const outro = await pedidoCobrado();
    await expirar(outro.loja.id, outro.pedido.id);
    conflito(await simular(outro.loja, outro.pedido.id, outro.token));
    expect((await lerPedido(outro.loja, outro.pedido.id, outro.token)).pagamento?.simulavel).toBe(
      false,
    );
  });

  it('pedido ainda sem cobrança dá 409 e simulavel acompanha o estado', async () => {
    const token = await carrinhoComProduto(LOJAS.aurora);
    const resposta = await chamar(app, 'POST', '/vitrine/checkout', corpoCheckout(PRECO + FRETE), {
      host: LOJAS.aurora.host,
      token,
      chave: randomUUID(),
    });
    const pedido = pedidoRespostaSchema.parse(resposta.json());
    expect(pedido.pagamento).toBeNull();
    expect((await simular(LOJAS.aurora, pedido.id, token)).statusCode).toBe(409);
  });

  it('limite por IP: depois de 10 simulações, 429', async () => {
    const ip = ipAleatorio();
    for (let i = 0; i < 10; i++) {
      const resposta = await simular(LOJAS.aurora, randomUUID(), novoToken(), app, ip);
      expect(resposta.statusCode, `tentativa ${i + 1}`).toBe(404);
    }
    const bloqueada = await simular(LOJAS.aurora, randomUUID(), novoToken(), app, ip);
    expect(bloqueada.statusCode).toBe(429);
  });

  it('com o falso indisponível no ambiente (produção), o webhook do falso responde 404', async () => {
    const outraApp = await criarApp({
      ajustar: (construtor) =>
        construtor.overrideProvider(FabricaPagamentoFalso).useFactory({
          inject: [ProvedorPagamentoFalso],
          factory: (falso: ProvedorPagamentoFalso) => ({
            nome: 'falso',
            disponivel: false,
            semCredenciais: true,
            montar: () => falso,
          }),
        }),
    });
    try {
      // A loja tem a integração com o falso, mas ele não vale aqui: como se a rota não existisse.
      const dados = { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` };
      const bruto = JSON.stringify(dados);
      const webhook = await outraApp.inject({
        method: 'POST',
        url: `/webhooks/pagamentos/falso/${aurora.id}`,
        headers: {
          'content-type': 'application/json',
          [CABECALHO_ASSINATURA_FALSO]: assinarWebhookFalso(
            chaveWebhook(),
            aurora.id,
            Buffer.from(bruto),
          ),
        },
        payload: bruto,
        remoteAddress: ipAleatorio(),
      });
      expect(webhook.statusCode).toBe(404);
    } finally {
      await outraApp.close();
    }
  });
});

describe('worker: envio do webhook falso por HTTP e confirmação', () => {
  let worker: INestApplicationContext;
  let configuracao: Configuracao;

  beforeAll(async () => {
    // A app de teste escuta numa porta: o worker a chama como chamaria a API (API_URL_INTERNA).
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    configuracao = carregarConfiguracao({
      ...process.env,
      LOG_LEVEL: 'silent',
      API_URL_INTERNA: `http://127.0.0.1:${port}`,
    });
    const modulo = await Test.createTestingModule({
      imports: [WorkerModule.registrar(configuracao)],
    }).compile();
    modulo.useLogger(false);
    worker = await modulo.init();
  });

  afterAll(async () => {
    await worker?.close();
  });

  it('o consumidor do worker envia o webhook assinado e a confirmação deixa o pedido pago', async () => {
    const { pedido, token, loja, idExterno } = await pedidoCobrado();
    expect((await simular(loja, pedido.id, token)).statusCode).toBe(202);
    const [pendente] = await eventos(
      loja.id,
      EVENTO_WEBHOOK_FALSO_PENDENTE,
      'idExterno',
      idExterno,
    );
    const job = paraJob(loja.id, pendente!);

    const envio = worker.get(WebhookFalsoConsumidor);
    expect(envio.tipos).toEqual([EVENTO_WEBHOOK_FALSO_PENDENTE]);
    await executarJobDaLoja(contexto, job, job.eventoId, () => envio.tratar(job));
    // Reenvio (job repetido): mesma linha, nenhum evento a mais.
    await executarJobDaLoja(contexto, job, job.eventoId, () => envio.tratar(job));
    expect(await webhooksCom(loja.id, String(job.dados.eventoId))).toHaveLength(1);

    const doWorker = worker.get(ConfirmacaoPagamentoConsumidor);
    expect(await confirmar(loja.id, idExterno, doWorker)).toBe('aprovado');
    expect((await lerPedido(loja, pedido.id, token)).status).toBe('pago');
  });

  it('assinatura recusada (401) vira UnrecoverableError', async () => {
    const { pedido, token, loja, idExterno } = await pedidoCobrado();
    expect((await simular(loja, pedido.id, token)).statusCode).toBe(202);
    const [pendente] = await eventos(
      loja.id,
      EVENTO_WEBHOOK_FALSO_PENDENTE,
      'idExterno',
      idExterno,
    );
    const job = paraJob(loja.id, pendente!);

    const outraChave = { ...configuracao, CHAVE_HMAC: randomBytes(32).toString('base64') };
    const falsoErrado = new ProvedorPagamentoFalso(banco, contexto, outraChave);
    const envio = new WebhookFalsoConsumidor(outraChave, falsoErrado, contexto);
    await expect(
      executarJobDaLoja(contexto, job, job.eventoId, () => envio.tratar(job)),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await webhooksCom(loja.id, String(job.dados.eventoId))).toHaveLength(0);
  });
});
