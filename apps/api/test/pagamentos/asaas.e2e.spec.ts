import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  checkoutConflitoSchema,
  integracaoRespostaSchema,
  listaIntegracoesRespostaSchema,
  listaPedidosPainelRespostaSchema,
  pedidoDetalhePainelSchema,
  pedidoRespostaSchema,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import { UnrecoverableError } from 'bullmq';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { CONFIGURACAO, type Configuracao } from '../../src/config/configuracao.js';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { VarredorPedidos } from '../../src/infra/banco/varredor-pedidos.service.js';
import { REDIS } from '../../src/infra/redis/redis.module.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { DadosJobEvento } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { AusenciaIntegracao } from '../../src/modules/integracoes/ausencia-integracao.js';
import { IntegracoesLeitura } from '../../src/modules/integracoes/integracoes.leitura.js';
import { EVENTO_TESTE_SOLICITADO } from '../../src/modules/integracoes/integracoes.service.js';
import { TesteConexaoConsumidor } from '../../src/modules/integracoes/teste-conexao.consumidor.js';
import { validarBrCode } from '../../src/modules/pagamentos/br-code.js';
import { CobrancaPedidoConsumidor } from '../../src/modules/pagamentos/cobranca-pedido.consumidor.js';
import { ConciliacaoPagamentosService } from '../../src/modules/pagamentos/conciliacao-pagamentos.service.js';
import { ConfirmacaoPagamentoService } from '../../src/modules/pagamentos/confirmacao-pagamento.service.js';
import { EVENTO_ESTORNO_SOLICITADO } from '../../src/modules/pagamentos/estorno-pagamento.js';
import { EstornoPagamentoService } from '../../src/modules/pagamentos/estorno-pagamento.service.js';
import { ExpiracaoPedidosService } from '../../src/modules/pagamentos/expiracao-pedidos.service.js';
import { FabricasFrete } from '../../src/modules/frete/fabricas-frete.js';
import { FabricasPagamento } from '../../src/modules/pagamentos/fabricas-pagamento.js';
import { ErroProvedorPagamento } from '../../src/modules/pagamentos/provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from '../../src/modules/pagamentos/resolvedor-provedor-pagamento.js';
import { PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { AsaasFalso, eventoWebhook } from '../apoio/asaas-falso.js';
import { naLoja } from '../apoio/banco.js';
import { ligarFreteFalso } from '../apoio/frete.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Adaptador Asaas (etapa 5, fatias 3b e 3c) contra o servidor falso do Asaas. Lojas novas: as da
// semente seguem com o falso ativo para os outros arquivos.
const ASAAS = '/painel/integracoes/pagamento/asaas';
/** API_URL_PUBLICA de teste: o teste de conexão cria o webhook com ela. */
const API_PUBLICA = 'https://api.teste.local';
/** Um dos IPs oficiais do Asaas (IPS_WEBHOOK_ASAAS padrão). */
const IP_ASAAS = '54.94.183.101';
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };
const TOTAL = 7000; // 5000 do produto + 2000 do frete fixo falso

interface LojaTeste {
  id: string;
  subdominio: string;
  dono: string;
  chave: string;
}

let asaas: AsaasFalso;
let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let contexto: ContextoRequisicao;
let banco: BancoLoja;
let resolvedor: ResolvedorProvedorPagamento;
let testeConexao: TesteConexaoConsumidor;
let cobranca: CobrancaPedidoConsumidor;
let expiracao: ExpiracaoPedidosService;
let confirmacao: ConfirmacaoPagamentoService;
let conciliacao: ConciliacaoPagamentosService;

/** CPF válido ao acaso: o teto por CPF do checkout fica no Redis, que sobrevive entre execuções. */
function novoCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return d.join('');
}

async function novaLoja(): Promise<LojaTeste> {
  const subdominio = `asaas-${randomUUID().slice(0, 8)}`;
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Asaas', $1, '11222333000181', 'ativa') returning id`,
    [subdominio],
  );
  const id = rows[0]!.id;
  const dono = randomUUID();
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    dono,
    'Dono',
    `${dono}@teste.local`,
  ]);
  await naLoja(poolPlataforma, id, (c) =>
    c.query("insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')", [
      id,
      dono,
    ]),
  );
  await ligarFreteFalso(poolApp, id);
  return { id, subdominio, dono, chave: asaas.novaConta() };
}

function pedir(
  metodo: 'GET' | 'PUT' | 'POST',
  url: string,
  loja: LojaTeste,
  payload?: Record<string, unknown>,
) {
  return app.inject({
    method: metodo,
    url,
    headers: comoLojista(loja.dono, loja.id),
    ...(payload !== undefined && { payload }),
  });
}

const consultar = <T extends pg.QueryResultRow>(
  loja: string,
  sql: string,
  valores: unknown[] = [],
) => naLoja(poolApp, loja, async (c) => (await c.query<T>(sql, valores)).rows);

const comoJob = <T>(tenantId: string, fn: () => Promise<T>) =>
  executarJobDaLoja(contexto, { tenantId }, null, fn);

/** Pede o teste e roda o job do worker; devolve o desfecho. */
async function testar(loja: LojaTeste) {
  expect((await pedir('POST', `${ASAAS}/testar`, loja)).statusCode).toBe(202);
  const [linha] = await consultar<{
    id: string;
    agregado_id: string;
    dados: Record<string, unknown>;
  }>(
    loja.id,
    'select id, agregado_id, dados from outbox_eventos where tipo = $1 order by criado_em desc, id limit 1',
    [EVENTO_TESTE_SOLICITADO],
  );
  const job: DadosJobEvento = {
    tenantId: loja.id,
    eventoId: linha!.id,
    tipo: EVENTO_TESTE_SOLICITADO,
    agregadoId: linha!.agregado_id,
    dados: linha!.dados,
  };
  return executarJobDaLoja(contexto, job, job.eventoId, () => testeConexao.testar(job));
}

async function conectar(loja: LojaTeste, chaveApi = loja.chave) {
  const resposta = await pedir('PUT', ASAAS, loja, {
    ambiente: 'sandbox',
    credenciais: { chaveApi },
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return resposta;
}

/** Conecta, testa e ativa o Asaas na loja. */
async function ligarAsaas(loja: LojaTeste) {
  await conectar(loja);
  expect(await testar(loja)).toBe('ok');
  const ativada = await pedir('POST', `${ASAAS}/ativar`, loja);
  expect(ativada.statusCode, ativada.body).toBe(200);
}

let momento = Date.now();
function vitrine(
  loja: LojaTeste,
  caminho: string,
  corpo: unknown,
  extra: { token: string; chave?: string },
) {
  const texto = JSON.stringify(corpo);
  momento = Math.max(Date.now(), momento + 1);
  return app.inject({
    method: 'POST',
    url: caminho,
    headers: {
      ...comoVitrine(hostDaLoja(loja.subdominio), 'POST', caminho, {
        corpo: texto,
        carrinho: extra.token,
        ip: ipAleatorio(),
        momento,
        idempotencia: extra.chave,
      }),
      'content-type': 'application/json',
    },
    payload: texto,
  });
}

/** Pedido Pix criado pelo checkout da vitrine (sem a cobrança, que é do worker). */
function pedidoPix(loja: LojaTeste, cpf = novoCpf()) {
  return pedidoCom(loja, 'pix', cpf);
}

/** Resposta crua do checkout (para conferir recusas). */
async function checkout(loja: LojaTeste, metodoPagamento: 'pix' | 'cartao', cpf = novoCpf()) {
  const produto = await pedir('POST', '/painel/produtos', loja, {
    nome: `Asaas ${randomUUID().slice(0, 8)}`,
    status: 'ativo',
    variacoes: [{ custoCentavos: 1000, ...MEDIDAS, precoCentavos: 5000, estoqueInicial: 5 }],
  });
  expect(produto.statusCode, produto.body).toBe(201);
  const variacaoId = produtoPainelRespostaSchema.parse(produto.json()).variacoes[0]!.id;
  const token = randomBytes(32).toString('base64url');
  const item = await vitrine(
    loja,
    '/vitrine/carrinho/itens',
    { variacaoId, quantidade: 1 },
    { token },
  );
  expect(item.statusCode, item.body).toBe(200);
  const resposta = await vitrine(
    loja,
    '/vitrine/checkout',
    {
      cliente: { email: 'ana@exemplo.com', nome: 'Ana Souza', cpf, telefone: '11987654321' },
      endereco: {
        cep: '01310100',
        logradouro: 'Av. Paulista',
        numero: '1000',
        bairro: 'Bela Vista',
        cidade: 'São Paulo',
        uf: 'SP',
      },
      metodoPagamento,
      totalEsperadoCentavos: TOTAL,
    },
    { token, chave: randomUUID() },
  );
  return { resposta, token };
}

async function pedidoCom(loja: LojaTeste, metodo: 'pix' | 'cartao', cpf = novoCpf()) {
  const { resposta, token } = await checkout(loja, metodo, cpf);
  expect(resposta.statusCode, resposta.body).toBe(201);
  return { pedido: pedidoRespostaSchema.parse(resposta.json()), cpf, token };
}

/** O pedido como a loja o lê (GET /vitrine/pedidos/:id com o token do carrinho). */
async function lerPedido(loja: LojaTeste, pedidoId: string, token: string) {
  const caminho = `/vitrine/pedidos/${pedidoId}`;
  const resposta = await app.inject({
    method: 'GET',
    url: caminho,
    headers: comoVitrine(hostDaLoja(loja.subdominio), 'GET', caminho, {
      carrinho: token,
      ip: ipAleatorio(),
    }),
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return pedidoRespostaSchema.parse(resposta.json());
}

/** Formas de pagamento aceitas pela integração do Asaas na loja. */
async function aceitar(loja: LojaTeste, metodos: ('pix' | 'cartao')[]) {
  const resposta = await pedir('PUT', `${ASAAS}/metodos`, loja, { metodos });
  expect(resposta.statusCode, resposta.body).toBe(200);
}

/** Entrega `pedido.criado` ao consumidor da cobrança, como o despachante. */
function cobrar(loja: LojaTeste, pedidoId: string) {
  const evento: DadosJobEvento = {
    tenantId: loja.id,
    eventoId: randomUUID(),
    tipo: 'pedido.criado',
    agregadoId: pedidoId,
    dados: { pedidoId },
  };
  return executarJobDaLoja(contexto, evento, evento.eventoId, () => cobranca.tratar(evento));
}

const pagamentosDo = (loja: LojaTeste, pedidoId: string) =>
  consultar<{
    status: string;
    id_externo: string | null;
    pix_copia_cola: string | null;
    url_pagamento: string | null;
    provedor: string;
  }>(
    loja.id,
    'select status, id_externo, pix_copia_cola, url_pagamento, provedor from pagamentos where pedido_id = $1 order by created_at',
    [pedidoId],
  );

const statusPedido = async (loja: LojaTeste, pedidoId: string) =>
  (
    await consultar<{ status: string }>(loja.id, 'select status from pedidos where id = $1', [
      pedidoId,
    ])
  )[0]!.status;

/** Expira o pedido como se o relógio estivesse 1 min depois do prazo (dentro da 1 h de consulta). */
async function expirarDepoisDoPrazo(loja: LojaTeste, pedidoId: string) {
  const [linha] = await consultar<{ expira_em: Date }>(
    loja.id,
    'select expira_em from pedidos where id = $1',
    [pedidoId],
  );
  const relogio = vi.spyOn(Date, 'now').mockReturnValue(linha!.expira_em.getTime() + 60_000);
  try {
    return await comoJob(loja.id, () => expiracao.expirarPedido(pedidoId));
  } finally {
    relogio.mockRestore();
  }
}

beforeAll(async () => {
  asaas = await AsaasFalso.iniciar();
  process.env.ASAAS_URL_SANDBOX = asaas.url;
  process.env.ASAAS_URL_PRODUCAO = asaas.url;
  process.env.ASAAS_TIMEOUT_MS = '1000';
  process.env.API_URL_PUBLICA = API_PUBLICA;
  app = await criarApp();
  const bancoE2E = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: bancoE2E.urlApp, max: 3 });
  poolPlataforma = new pg.Pool({ connectionString: bancoE2E.urlPlataforma, max: 2 });
  contexto = app.get(ContextoRequisicao);
  banco = app.get(BancoLoja);
  resolvedor = app.get(ResolvedorProvedorPagamento, { strict: false });
  testeConexao = new TesteConexaoConsumidor(
    banco,
    contexto,
    app.get(IntegracoesLeitura, { strict: false }),
    app.get(FabricasPagamento, { strict: false }),
    app.get(FabricasFrete, { strict: false }),
    app.get(AusenciaIntegracao, { strict: false }),
  );
  cobranca = new CobrancaPedidoConsumidor(banco, contexto, resolvedor);
  const pedidos = app.get(PedidosService, { strict: false });
  confirmacao = new ConfirmacaoPagamentoService(banco, pedidos, resolvedor, contexto);
  expiracao = new ExpiracaoPedidosService(banco, contexto, pedidos, confirmacao, resolvedor);
  conciliacao = new ConciliacaoPagamentosService(
    app.get<Configuracao>(CONFIGURACAO, { strict: false }),
    app.get<Redis>(REDIS, { strict: false }),
    banco,
    contexto,
    resolvedor,
    confirmacao,
  );
});

afterEach(() => asaas.limparAlavancas());

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
  await asaas?.fechar();
  delete process.env.ASAAS_URL_SANDBOX;
  delete process.env.ASAAS_URL_PRODUCAO;
  delete process.env.ASAAS_TIMEOUT_MS;
  delete process.env.API_URL_PUBLICA;
});

describe('Asaas: conectar e testar', () => {
  it('aparece como disponível; conectar guarda só a dica, nunca a chave nem o token', async () => {
    const loja = await novaLoja();
    const lista = listaIntegracoesRespostaSchema.parse(
      (await pedir('GET', '/painel/integracoes', loja)).json(),
    );
    expect(lista.provedoresPagamento).toContain('asaas');

    const resposta = await conectar(loja);
    expect(integracaoRespostaSchema.parse(resposta.json())).toMatchObject({
      provedor: 'asaas',
      ambiente: 'sandbox',
      configurada: true,
      credencialDica: `…${loja.chave.slice(-4)}`,
      ativa: false,
      statusConexao: 'nao_testada',
    });
    const [linha] = await consultar<{ credenciais_cifradas: string }>(
      loja.id,
      "select credenciais_cifradas from integracoes_loja where provedor = 'asaas'",
    );
    const listaDepois = await pedir('GET', '/painel/integracoes', loja);
    const auditoria = await consultar(
      loja.id,
      "select dados from auditoria_loja where acao like 'integracao.%'",
    );
    for (const texto of [
      resposta.body,
      listaDepois.body,
      linha!.credenciais_cifradas,
      JSON.stringify(auditoria),
    ]) {
      expect(texto).not.toContain(loja.chave);
      expect(texto).not.toContain(loja.chave.slice(11, 40));
    }
    // O token do webhook nasce cifrado junto com a chave e não vem do cliente.
    const comToken = await pedir('PUT', ASAAS, loja, {
      ambiente: 'sandbox',
      credenciais: { chaveApi: loja.chave, tokenWebhook: 'x'.repeat(43) },
    });
    expect(comToken.statusCode).toBe(400);
    expect(comToken.body).not.toContain(loja.chave);
  });

  it('o ambiente e a chave são obrigatórios (400)', async () => {
    const loja = await novaLoja();
    for (const payload of [
      {},
      { ambiente: 'sandbox' },
      { credenciais: { chaveApi: loja.chave } },
    ]) {
      expect((await pedir('PUT', ASAAS, loja, payload)).statusCode, JSON.stringify(payload)).toBe(
        400,
      );
    }
  });

  it('teste de conexão: ok com a chave da conta; falhou com credenciais_invalidas com outra', async () => {
    const loja = await novaLoja();
    await conectar(loja);
    expect(await testar(loja)).toBe('ok');
    expect(asaas.requisicoes.at(-1)).toMatchObject({ caminho: '/v3/webhooks', chave: loja.chave });

    await conectar(loja, `$aact_hmlg_${randomBytes(24).toString('hex')}`);
    expect(await testar(loja)).toBe('falhou');
    const [linha] = await consultar<{ status_conexao: string; erro_codigo: string }>(
      loja.id,
      "select status_conexao, erro_codigo from integracoes_loja where provedor = 'asaas'",
    );
    expect(linha).toEqual({ status_conexao: 'falhou', erro_codigo: 'credenciais_invalidas' });
  });

  it('Asaas fora do ar no teste: falhou com provedor_indisponivel', async () => {
    const loja = await novaLoja();
    await conectar(loja);
    asaas.falhar(503);
    expect(await testar(loja)).toBe('falhou');
    const [linha] = await consultar<{ erro_codigo: string }>(
      loja.id,
      "select erro_codigo from integracoes_loja where provedor = 'asaas'",
    );
    expect(linha!.erro_codigo).toBe('provedor_indisponivel');
  });
});

describe('Asaas: cobrança Pix do pedido', () => {
  it('checkout → cobrança: Pix com BR Code válido e cliente sem notificações do Asaas', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido, cpf } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);

    const [pagamento] = await pagamentosDo(loja, pedido.id);
    expect(pagamento).toMatchObject({ status: 'pendente', provedor: 'asaas' });
    expect(pagamento!.id_externo).toMatch(/^pay_/);
    expect(validarBrCode(pagamento!.pix_copia_cola!)).toBe(true);

    const conta = asaas.conta(loja.chave);
    expect([...conta.clientes.values()]).toMatchObject([
      { cpfCnpj: cpf, name: 'Ana Souza', email: null, notificationDisabled: true },
    ]);
    expect(conta.cobrancas.get(pagamento!.id_externo!)).toMatchObject({
      value: 70,
      billingType: 'PIX',
    });
  });

  it('o job repetido não cria segunda cobrança nem segundo cliente', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);
    await cobrar(loja, pedido.id);
    const conta = asaas.conta(loja.chave);
    expect(conta.cobrancas.size).toBe(1);
    expect(conta.clientes.size).toBe(1);

    // Pagamento gravado sem id externo (job interrompido): a nova entrega reaproveita pela referência.
    const loja2 = await novaLoja();
    await ligarAsaas(loja2);
    const { pedido: pedido2 } = await pedidoPix(loja2);
    asaas.qrInvalido = true; // cria cliente e cobrança, falha no QR (repetível)
    await expect(cobrar(loja2, pedido2.id)).rejects.toMatchObject({ codigo: 'resposta_invalida' });
    asaas.qrInvalido = false;
    await cobrar(loja2, pedido2.id);
    const conta2 = asaas.conta(loja2.chave);
    expect(conta2.cobrancas.size).toBe(1);
    expect(conta2.clientes.size).toBe(1);
    const [pagamento2] = await pagamentosDo(loja2, pedido2.id);
    expect(pagamento2!.id_externo).toBe([...conta2.cobrancas.keys()][0]);
  });

  it('timeout e 500: erro repetível (a fila repete), pagamento pendente sem id; depois conclui', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido, cpf } = await pedidoPix(loja);

    asaas.atrasar(1_500);
    const timeout = await cobrar(loja, pedido.id).then(
      () => null,
      (e: unknown) => e,
    );
    expect(timeout).toBeInstanceOf(ErroProvedorPagamento);
    expect(timeout).toMatchObject({ codigo: 'provedor_indisponivel', repetivel: true });
    expect((timeout as Error).message).not.toContain(cpf);

    asaas.falhar(500);
    await expect(cobrar(loja, pedido.id)).rejects.toMatchObject({
      codigo: 'provedor_indisponivel',
    });
    expect(await pagamentosDo(loja, pedido.id)).toMatchObject([
      { status: 'pendente', id_externo: null },
    ]);

    await cobrar(loja, pedido.id);
    expect((await pagamentosDo(loja, pedido.id))[0]!.id_externo).toMatch(/^pay_/);
  });

  it('401: não repetível, vai para a fila de problemas sem CPF; o pagamento é cancelado', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido, cpf } = await pedidoPix(loja);
    asaas.falhar(401);
    const erro = await cobrar(loja, pedido.id).then(
      () => null,
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(UnrecoverableError);
    expect((erro as Error).message).toBe('provedor_pagamento:credenciais_invalidas');
    expect(JSON.stringify({ m: (erro as Error).message, s: (erro as Error).stack })).not.toContain(
      cpf,
    );
    expect(await pagamentosDo(loja, pedido.id)).toMatchObject([
      { status: 'cancelado', id_externo: null },
    ]);
  });
});

describe('Asaas: confirmação pela expiração (a rede de segurança do webhook)', () => {
  it('pago no Asaas: a expiração consulta e confirma o pedido', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);
    asaas.mudarStatus(loja.chave, pagamento!.id_externo!, 'RECEIVED');

    expect(await expirarDepoisDoPrazo(loja, pedido.id)).toBe('pago');
    expect(await statusPedido(loja, pedido.id)).toBe('pago');
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('aprovado');
  });

  it('paga, mas com outra chave (outra loja na mesma conta): não confirma, o pedido expira', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);
    asaas.mudarStatus(loja.chave, pagamento!.id_externo!, 'RECEIVED');
    asaas.conta(loja.chave).cobrancas.get(pagamento!.id_externo!)!.externalReference = randomUUID();

    expect(await expirarDepoisDoPrazo(loja, pedido.id)).toBe('expirado');
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('pendente');
  });

  it('apagada no Asaas: o pedido expira', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);
    asaas.apagar(loja.chave, pagamento!.id_externo!);

    expect(await expirarDepoisDoPrazo(loja, pedido.id)).toBe('expirado');
    expect(await statusPedido(loja, pedido.id)).toBe('expirado');
  });
});

/** Webhook como o Asaas manda: corpo do evento e o token no cabeçalho. */
function webhook(
  lojaId: string,
  corpo: unknown,
  token: string | undefined,
  ip: string = ipAleatorio(),
) {
  return app.inject({
    method: 'POST',
    url: `/webhooks/pagamentos/asaas/${lojaId}`,
    headers: {
      'content-type': 'application/json',
      ...(token === undefined ? {} : { 'asaas-access-token': token }),
    },
    payload: JSON.stringify(corpo),
    remoteAddress: ip,
  });
}

/** O webhook que o teste de conexão criou na conta da loja (com o token guardado). */
function webhookDaConta(loja: LojaTeste) {
  const webhooks = [...asaas.conta(loja.chave).webhooks.values()];
  expect(webhooks).toHaveLength(1);
  return webhooks[0]!;
}

/** Entrega os `pagamento.notificado` da loja ainda não confirmados, como o despachante. */
async function confirmarNotificados(loja: LojaTeste) {
  const eventos = await consultar<{ dados: { provedor: string; idExterno: string } }>(
    loja.id,
    "select dados from outbox_eventos where tipo = 'pagamento.notificado'",
  );
  for (const { dados } of eventos) {
    await comoJob(loja.id, () =>
      confirmacao.confirmarCobranca(loja.id, dados.provedor, dados.idExterno),
    );
  }
  return eventos.length;
}

describe('Asaas: webhook criado no teste de conexão (fatia 3c)', () => {
  it('cria o webhook com a URL da loja, o token guardado e os 5 eventos de cobrança', async () => {
    const loja = await novaLoja();
    await conectar(loja);
    expect(await testar(loja)).toBe('ok');
    const criado = webhookDaConta(loja);
    expect(criado).toMatchObject({
      url: `${API_PUBLICA}/webhooks/pagamentos/asaas/${loja.id}`,
      enabled: true,
      interrupted: false,
      sendType: 'SEQUENTIALLY',
      events: [
        'PAYMENT_RECEIVED',
        'PAYMENT_CONFIRMED',
        'PAYMENT_REFUNDED',
        'PAYMENT_DELETED',
        'PAYMENT_CHARGEBACK_REQUESTED',
      ],
    });
    expect(criado.authToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('reconectar e testar de novo atualiza o token (não cria outro webhook)', async () => {
    const loja = await novaLoja();
    await conectar(loja);
    expect(await testar(loja)).toBe('ok');
    const primeiro = webhookDaConta(loja).authToken;
    await conectar(loja);
    expect(await testar(loja)).toBe('ok');
    const atualizado = webhookDaConta(loja);
    expect(atualizado.authToken).not.toBe(primeiro);
    // O token antigo deixa de valer.
    const resposta = await webhook(loja.id, eventoWebhook('pay_123'), primeiro!);
    expect(resposta.statusCode).toBe(401);
  });

  it('conta já com 10 webhooks: falhou com webhooks_esgotados', async () => {
    const loja = await novaLoja();
    for (let i = 0; i < 10; i++) {
      asaas.conta(loja.chave).webhooks.set(`w${i}`, {
        id: `w${i}`,
        name: 'Outro',
        url: `https://outro.teste/${i}`,
        email: null,
        enabled: true,
        interrupted: false,
        authToken: null,
        sendType: 'SEQUENTIALLY',
        events: ['PAYMENT_CREATED'],
      });
    }
    await conectar(loja);
    expect(await testar(loja)).toBe('falhou');
    const [linha] = await consultar<{ erro_codigo: string }>(
      loja.id,
      "select erro_codigo from integracoes_loja where provedor = 'asaas'",
    );
    expect(linha!.erro_codigo).toBe('webhooks_esgotados');
  });
});

describe('Asaas: webhook recebido (fatia 3c)', () => {
  it('pago no Asaas e webhook com o token: 200, pagamento.notificado gravado e pedido confirmado', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);
    asaas.mudarStatus(loja.chave, pagamento!.id_externo!, 'RECEIVED');
    const evento = eventoWebhook(pagamento!.id_externo!);
    const token = webhookDaConta(loja).authToken!;

    const resposta = await webhook(loja.id, evento, token);
    expect(resposta.statusCode, resposta.body).toBe(200);
    const recebidos = await consultar<{ evento_externo_id: string }>(
      loja.id,
      "select evento_externo_id from webhooks_recebidos where provedor = 'asaas'",
    );
    expect(recebidos.map((r) => r.evento_externo_id)).toEqual([evento.id]);

    expect(await confirmarNotificados(loja)).toBe(1);
    expect(await statusPedido(loja, pedido.id)).toBe('pago');
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('aprovado');

    // O Asaas reenvia (entrega "pelo menos uma vez"): 200, sem segundo registro.
    expect((await webhook(loja.id, evento, token)).statusCode).toBe(200);
    const [{ total }] = (await consultar<{ total: number }>(
      loja.id,
      "select count(*)::int as total from webhooks_recebidos where provedor = 'asaas'",
    )) as [{ total: number }];
    expect(total).toBe(1);
  });

  it('token errado, ausente ou corpo malformado: 401, nada gravado', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const token = webhookDaConta(loja).authToken!;
    expect((await webhook(loja.id, eventoWebhook('pay_1'), 'y'.repeat(43))).statusCode).toBe(401);
    expect((await webhook(loja.id, eventoWebhook('pay_1'), undefined)).statusCode).toBe(401);
    expect((await webhook(loja.id, { id: 'evt_1', event: 'X' }, token)).statusCode).toBe(401);
    const recebidos = await consultar(loja.id, 'select 1 from webhooks_recebidos');
    expect(recebidos).toHaveLength(0);
  });

  it('cobrança de outra loja na mesma conta: aceito, mas não confirma nada', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { pedido } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);
    asaas.mudarStatus(loja.chave, pagamento!.id_externo!, 'RECEIVED');
    // A cobrança é de outra loja do mesmo lojista (outra chave de idempotência).
    asaas.conta(loja.chave).cobrancas.get(pagamento!.id_externo!)!.externalReference = randomUUID();
    const token = webhookDaConta(loja).authToken!;

    const resposta = await webhook(loja.id, eventoWebhook(pagamento!.id_externo!), token);
    expect(resposta.statusCode).toBe(200);
    await confirmarNotificados(loja);
    expect(await statusPedido(loja, pedido.id)).not.toBe('pago');
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('pendente');
  });

  it('loja sem integração: 404; a segunda vez não vai ao banco (cache); conectar limpa o cache', async () => {
    const loja = await novaLoja();
    const evento = eventoWebhook('pay_1');
    const espiao = vi.spyOn(resolvedor, 'resolver');
    try {
      expect((await webhook(loja.id, evento, 'x'.repeat(43))).statusCode).toBe(404);
      expect(espiao).toHaveBeenCalledTimes(1);
      expect((await webhook(loja.id, evento, 'x'.repeat(43))).statusCode).toBe(404);
      expect(espiao).toHaveBeenCalledTimes(1);

      await conectar(loja);
      // Conectada (token novo, ainda não testada): o webhook volta a ler o banco e confere o token.
      expect((await webhook(loja.id, evento, 'x'.repeat(43))).statusCode).toBe(401);
      expect(espiao).toHaveBeenCalledTimes(2);
    } finally {
      espiao.mockRestore();
    }
  });

  it('loja inexistente: 404 e marcada no cache', async () => {
    const inexistente = randomUUID();
    const ausencia = app.get(AusenciaIntegracao, { strict: false });
    expect((await webhook(inexistente, eventoWebhook('pay_1'), 'x'.repeat(43))).statusCode).toBe(
      404,
    );
    expect(await ausencia.marcada(inexistente, 'asaas')).toBe(true);
  });

  it('o teste ok limpa o cache (webhook que marcou a ausência depois do commit da conexão)', async () => {
    const loja = await novaLoja();
    const ausencia = app.get(AusenciaIntegracao, { strict: false });
    await conectar(loja);
    await ausencia.marcar(loja.id, 'asaas');
    expect(await testar(loja)).toBe('ok');
    expect(await ausencia.marcada(loja.id, 'asaas')).toBe(false);
  });

  it('falhas vindas de um IP do Asaas não barram webhooks de outra loja', async () => {
    const [visada, outra] = [await novaLoja(), await novaLoja()];
    await ligarAsaas(visada);
    await ligarAsaas(outra);
    // Uma conta do Asaas aponta para a loja visada com o token errado: muito além do teto global.
    for (let i = 0; i < 40; i++) {
      await webhook(visada.id, eventoWebhook('pay_1'), 'z'.repeat(43), IP_ASAAS);
    }
    const token = webhookDaConta(outra).authToken!;
    const resposta = await webhook(outra.id, eventoWebhook('pay_2'), token, IP_ASAAS);
    expect(resposta.statusCode, resposta.body).toBe(200);
  });
});

describe('Asaas: isolamento entre lojas', () => {
  it('a credencial cifrada da A não monta o adaptador na B', async () => {
    const A = await novaLoja();
    const B = await novaLoja();
    await conectar(A);
    await conectar(B);
    const [daA] = await consultar<{ credenciais_cifradas: string }>(
      A.id,
      "select credenciais_cifradas from integracoes_loja where provedor = 'asaas'",
    );
    await consultar(
      B.id,
      "update integracoes_loja set credenciais_cifradas = $1 where provedor = 'asaas'",
      [daA!.credenciais_cifradas],
    );
    expect(await comoJob(B.id, () => resolvedor.daLoja(B.id, 'asaas'))).toBeNull();
    expect(await testar(B)).toBe('falhou');
    // O webhook da B responde 404, mas sem a marca de "sem integração" (a integração existe).
    expect((await webhook(B.id, eventoWebhook('pay_1'), 'x'.repeat(43))).statusCode).toBe(404);
    expect(await app.get(AusenciaIntegracao, { strict: false }).marcada(B.id, 'asaas')).toBe(false);
  });

  it('o token do webhook da A não passa no webhook da B', async () => {
    const A = await novaLoja();
    const B = await novaLoja();
    await ligarAsaas(A);
    await ligarAsaas(B);
    const tokenA = webhookDaConta(A).authToken!;
    expect(webhookDaConta(B).url).toBe(`${API_PUBLICA}/webhooks/pagamentos/asaas/${B.id}`);
    expect((await webhook(A.id, eventoWebhook('pay_1'), tokenA)).statusCode).toBe(200);
    expect((await webhook(B.id, eventoWebhook('pay_1'), tokenA)).statusCode).toBe(401);
    expect(await consultar(B.id, 'select 1 from webhooks_recebidos')).toHaveLength(0);
  });

  it('a cobrança da Brisa usa a chave da Brisa (o Asaas confere a chave por requisição)', async () => {
    const A = await novaLoja();
    const B = await novaLoja();
    await ligarAsaas(A);
    await ligarAsaas(B);
    const { pedido } = await pedidoPix(B);
    const inicio = asaas.requisicoes.length;
    await cobrar(B, pedido.id);
    const chamadas = asaas.requisicoes.slice(inicio);
    expect(chamadas.length).toBeGreaterThan(0);
    expect(chamadas.every((r) => r.chave === B.chave)).toBe(true);
    expect(asaas.conta(A.chave).cobrancas.size).toBe(0);
    expect(asaas.conta(B.chave).cobrancas.size).toBe(1);

    // Com a loja A no contexto, o adaptador da A não acha a cobrança da B.
    const [pagamento] = await pagamentosDo(B, pedido.id);
    const daA = await comoJob(A.id, () => resolvedor.daLoja(A.id, 'asaas'));
    expect(await daA!.consultarCobranca(pagamento!.id_externo!)).toBeNull();
  });
});

describe('Asaas: cartão pela fatura hospedada (fatia 4a)', () => {
  it('cartão não aceito pela integração: 409 metodo_indisponivel, sem pedido', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    const { resposta } = await checkout(loja, 'cartao');
    expect(resposta.statusCode, resposta.body).toBe(409);
    expect(checkoutConflitoSchema.parse(resposta.json()).motivo).toBe('metodo_indisponivel');
    expect(await consultar(loja.id, 'select 1 from pedidos')).toHaveLength(0);
  });

  it('checkout com cartão: cobrança CREDIT_CARD e a fatura na resposta do pedido, sem código Pix', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    await aceitar(loja, ['pix', 'cartao']);
    const { pedido, token } = await pedidoCom(loja, 'cartao');
    expect(pedido).toMatchObject({ metodoPagamento: 'cartao', pagamento: null });
    await cobrar(loja, pedido.id);

    const [pagamento] = await pagamentosDo(loja, pedido.id);
    expect(pagamento).toMatchObject({
      status: 'pendente',
      provedor: 'asaas',
      pix_copia_cola: null,
    });
    const cobranca = asaas.conta(loja.chave).cobrancas.get(pagamento!.id_externo!)!;
    expect(cobranca).toMatchObject({ billingType: 'CREDIT_CARD', value: TOTAL / 100 });
    expect(pagamento!.url_pagamento).toBe(cobranca.invoiceUrl);

    const lido = await lerPedido(loja, pedido.id, token);
    expect(lido.pagamento).toMatchObject({
      status: 'pendente',
      pixCopiaCola: null,
      urlPagamento: cobranca.invoiceUrl,
      simulavel: false,
      // Sem folga no cartão: a cobrança vale até o fim da reserva (a expiração a cancela).
      expiraEm: pedido.expiraEm,
    });
    // O evento não leva a página de pagamento.
    const eventos = await consultar<{ dados: Record<string, unknown> }>(
      loja.id,
      "select dados from outbox_eventos where tipo = 'pagamento.criado'",
    );
    expect(eventos.map((e) => e.dados)).toEqual([
      expect.objectContaining({ metodo: 'cartao', valorCentavos: TOTAL }),
    ]);
    expect(JSON.stringify(eventos)).not.toContain('asaas.com');
  });

  it('fatura com host fora do Asaas: não grava a página (a fila repete)', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    await aceitar(loja, ['cartao']);
    const { pedido } = await pedidoCom(loja, 'cartao');
    asaas.hostFatura = 'golpe.exemplo.com';
    await expect(cobrar(loja, pedido.id)).rejects.toMatchObject({ codigo: 'resposta_invalida' });
    expect(await pagamentosDo(loja, pedido.id)).toMatchObject([
      { status: 'pendente', id_externo: null, url_pagamento: null },
    ]);
  });

  it('webhook PAYMENT_CONFIRMED: o pedido com cartão é confirmado', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    await aceitar(loja, ['cartao']);
    const { pedido } = await pedidoCom(loja, 'cartao');
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);
    asaas.mudarStatus(loja.chave, pagamento!.id_externo!, 'CONFIRMED');

    const resposta = await webhook(
      loja.id,
      eventoWebhook(pagamento!.id_externo!, 'PAYMENT_CONFIRMED'),
      webhookDaConta(loja).authToken!,
      IP_ASAAS,
    );
    expect(resposta.statusCode, resposta.body).toBe(200);
    expect(await confirmarNotificados(loja)).toBe(1);
    expect(await statusPedido(loja, pedido.id)).toBe('pago');
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('aprovado');
  });

  it('expiração: cancela a fatura no Asaas e o pagamento fica cancelado', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    await aceitar(loja, ['cartao']);
    const { pedido, token } = await pedidoCom(loja, 'cartao');
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);

    expect(await expirarDepoisDoPrazo(loja, pedido.id)).toBe('expirado');
    expect(asaas.conta(loja.chave).cobrancas.get(pagamento!.id_externo!)!.deleted).toBe(true);
    // A fatura some da resposta do pedido encerrado.
    expect((await lerPedido(loja, pedido.id, token)).pagamento?.urlPagamento).toBeNull();
    expect(await statusPedido(loja, pedido.id)).toBe('expirado');
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('cancelado');
    // Repetir não chama o Asaas de novo.
    const antes = asaas.requisicoes.length;
    expect(await expirarDepoisDoPrazo(loja, pedido.id)).toBe('ignorado');
    expect(asaas.requisicoes.length).toBe(antes);
  });

  it('expiração com a fatura paga no meio (o Asaas recusa apagar): confirma o pedido', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    await aceitar(loja, ['cartao']);
    const { pedido } = await pedidoCom(loja, 'cartao');
    await cobrar(loja, pedido.id);
    const [pagamento] = await pagamentosDo(loja, pedido.id);
    asaas.pagarNaRemocao = true;

    expect(await expirarDepoisDoPrazo(loja, pedido.id)).toBe('pago');
    expect(asaas.conta(loja.chave).cobrancas.get(pagamento!.id_externo!)!.deleted).toBe(false);
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('aprovado');
  });

  it('expiração com o Asaas recusando apagar a pendente: não expira (a fila repete)', async () => {
    const loja = await novaLoja();
    await ligarAsaas(loja);
    await aceitar(loja, ['cartao']);
    const { pedido } = await pedidoCom(loja, 'cartao');
    await cobrar(loja, pedido.id);
    asaas.recusarRemocao = true;

    await expect(expirarDepoisDoPrazo(loja, pedido.id)).rejects.toMatchObject({
      codigo: 'cancelamento_recusado',
    });
    expect(await statusPedido(loja, pedido.id)).toBe('aguardando_pagamento');
    expect((await pagamentosDo(loja, pedido.id))[0]!.status).toBe('pendente');
  });

  it('isolamento: o cartão aceito na A não vale na B, e a fatura da A não aparece na B', async () => {
    const a = await novaLoja();
    const b = await novaLoja();
    await ligarAsaas(a);
    await ligarAsaas(b);
    await aceitar(a, ['pix', 'cartao']);
    const { pedido } = await pedidoCom(a, 'cartao');
    await cobrar(a, pedido.id);

    const { resposta } = await checkout(b, 'cartao');
    expect(checkoutConflitoSchema.parse(resposta.json()).motivo).toBe('metodo_indisponivel');
    const daB = listaIntegracoesRespostaSchema.parse(
      (await pedir('GET', '/painel/integracoes', b)).json(),
    );
    const pagamentoDaB = daB.integracoes.find((i) => i.categoria === 'pagamento');
    expect(pagamentoDaB).toMatchObject({ metodos: ['pix'] });
    // Com a loja B na transação, o pagamento (e a fatura) da A não aparece.
    expect(
      await consultar(b.id, 'select url_pagamento from pagamentos where pedido_id = $1', [
        pedido.id,
      ]),
    ).toHaveLength(0);
    expect(asaas.conta(b.chave).cobrancas.size).toBe(0);
  });
});

describe('Asaas: estorno de pagamento divergente (fatia 5a)', () => {
  /** Pix pago no Asaas depois de o pedido ser cancelado, confirmado pelo webhook: divergente. */
  async function divergenteNoAsaas(loja: LojaTeste) {
    await ligarAsaas(loja);
    const { pedido } = await pedidoPix(loja);
    await cobrar(loja, pedido.id);
    const [pagamento] = await consultar<{ id: string; id_externo: string }>(
      loja.id,
      'select id, id_externo from pagamentos where pedido_id = $1',
      [pedido.id],
    );
    const pedidos = app.get(PedidosService, { strict: false });
    await executarTransacao(poolApp, loja.id, (tx) =>
      pedidos.transicionar(tx, loja.id, pedido.id, 'cancelado'),
    );
    asaas.mudarStatus(loja.chave, pagamento!.id_externo, 'RECEIVED');
    const token = webhookDaConta(loja).authToken!;
    expect((await webhook(loja.id, eventoWebhook(pagamento!.id_externo), token)).statusCode).toBe(
      200,
    );
    await confirmarNotificados(loja);
    return { pedido, pagamentoId: pagamento!.id, idExterno: pagamento!.id_externo, token };
  }

  const estado = async (loja: LojaTeste, pagamentoId: string) =>
    (
      await consultar<{
        status: string;
        estorno_estado: string | null;
        estorno_erro_codigo: string | null;
      }>(
        loja.id,
        'select status, estorno_estado, estorno_erro_codigo from pagamentos where id = $1',
        [pagamentoId],
      )
    )[0]!;

  const pedidosDeEstorno = (loja: LojaTeste, idExterno: string) =>
    asaas.requisicoes.filter(
      (r) => r.chave === loja.chave && r.caminho === `/v3/payments/${idExterno}/refund`,
    );

  const processar = (loja: LojaTeste, pagamentoId: string) =>
    comoJob(loja.id, () =>
      app.get(EstornoPagamentoService, { strict: false }).processar(pagamentoId),
    );

  it('dono estorna → REFUND_REQUESTED no Asaas → webhook PAYMENT_REFUNDED conclui', async () => {
    const loja = await novaLoja();
    const { pedido, pagamentoId, idExterno, token } = await divergenteNoAsaas(loja);
    expect(await estado(loja, pagamentoId)).toMatchObject({
      status: 'aprovado',
      estorno_estado: null,
    });

    const resposta = await pedir(
      'POST',
      `/painel/pedidos/${pedido.id}/pagamentos/${pagamentoId}/estornar`,
      loja,
    );
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect(
      await consultar(loja.id, 'select 1 from outbox_eventos where tipo = $1', [
        EVENTO_ESTORNO_SOLICITADO,
      ]),
    ).toHaveLength(1);

    expect(await processar(loja, pagamentoId)).toBe('solicitado');
    // Repetido (evento entregue de novo): consulta, vê o estorno em andamento e não pede outro.
    expect(await processar(loja, pagamentoId)).toBe('solicitado');
    expect(pedidosDeEstorno(loja, idExterno)).toHaveLength(1);
    expect(asaas.estornos(loja.chave, idExterno)).toBe(1);
    expect(await estado(loja, pagamentoId)).toMatchObject({ estorno_estado: 'solicitado' });

    asaas.concluirEstorno(loja.chave, idExterno);
    const evento = eventoWebhook(idExterno, 'PAYMENT_REFUNDED');
    expect((await webhook(loja.id, evento, token)).statusCode).toBe(200);
    await confirmarNotificados(loja);
    expect(await estado(loja, pagamentoId)).toMatchObject({
      status: 'estornado',
      estorno_estado: 'concluido',
    });
    // Nada do comprador vai ao Asaas no estorno.
    expect(JSON.stringify(pedidosDeEstorno(loja, idExterno))).not.toMatch(/Ana|ana@|11987654321/);
  });

  it('400 do Asaas (saldo insuficiente): falhou com estorno_recusado; tentar de novo pede o estorno', async () => {
    const loja = await novaLoja();
    const { pedido, pagamentoId, idExterno } = await divergenteNoAsaas(loja);
    const rota = `/painel/pedidos/${pedido.id}/pagamentos/${pagamentoId}/estornar`;
    expect((await pedir('POST', rota, loja)).statusCode).toBe(202);
    asaas.recusarEstorno = true;
    expect(await processar(loja, pagamentoId)).toBe('falhou');
    expect(await estado(loja, pagamentoId)).toMatchObject({
      status: 'aprovado',
      estorno_estado: 'falhou',
      estorno_erro_codigo: 'estorno_recusado',
    });
    expect((await pedir('POST', rota, loja)).statusCode).toBe(202);
    expect(await processar(loja, pagamentoId)).toBe('solicitado');
    expect(asaas.estornos(loja.chave, idExterno)).toBe(1);
  });

  it('Asaas fora do ar: erro repetível (a fila repete), o estorno continua solicitado', async () => {
    const loja = await novaLoja();
    const { pedido, pagamentoId } = await divergenteNoAsaas(loja);
    expect(
      (await pedir('POST', `/painel/pedidos/${pedido.id}/pagamentos/${pagamentoId}/estornar`, loja))
        .statusCode,
    ).toBe(202);
    asaas.falhar(503, 3);
    await expect(processar(loja, pagamentoId)).rejects.toBeInstanceOf(ErroProvedorPagamento);
    expect(await estado(loja, pagamentoId)).toMatchObject({ estorno_estado: 'solicitado' });
  });
});

describe('Asaas: conciliação diária (fatia 6a)', () => {
  let loja: LojaTeste;

  beforeAll(async () => {
    loja = await novaLoja();
    await ligarAsaas(loja);
  });

  const conciliar = (alvo: LojaTeste = loja) =>
    comoJob(alvo.id, () => conciliacao.conciliarLoja('asaas'));

  /** Ações da rodada (só as que aconteceram). */
  async function acoes(alvo: LojaTeste = loja) {
    const resultado = await conciliar(alvo);
    if (resultado.situacao !== 'concluida') throw new Error(resultado.situacao);
    return resultado.acoes;
  }

  const pagamentoDe = async (alvo: LojaTeste, pedidoId: string) =>
    (
      await consultar<{
        id: string;
        status: string;
        id_externo: string | null;
        chave_idempotencia: string;
        estornado_fora_em: Date | null;
        contestacao: string | null;
        contestacao_em: Date | null;
        contestacao_encerrada_em: Date | null;
      }>(
        alvo.id,
        `select id, status, id_externo, chave_idempotencia, estornado_fora_em, contestacao,
                contestacao_em, contestacao_encerrada_em
           from pagamentos where pedido_id = $1 order by created_at desc limit 1`,
        [pedidoId],
      )
    )[0]!;

  const eventos = (alvo: LojaTeste, tipo: string, agregado: string) =>
    consultar<{ dados: Record<string, unknown> }>(
      alvo.id,
      'select dados from outbox_eventos where tipo = $1 and agregado_id = $2',
      [tipo, agregado],
    );

  /** Pedido Pix com a cobrança criada no Asaas. */
  async function comCobranca(alvo: LojaTeste = loja) {
    const { pedido } = await pedidoPix(alvo);
    await cobrar(alvo, pedido.id);
    const pagamento = await pagamentoDe(alvo, pedido.id);
    return { pedido, pagamento, idExterno: pagamento.id_externo! };
  }

  /** Pedido pago e confirmado (pagamento aprovado). */
  async function pago(alvo: LojaTeste = loja) {
    const dados = await comCobranca(alvo);
    asaas.mudarStatus(alvo.chave, dados.idExterno, 'RECEIVED');
    expect(
      await comoJob(alvo.id, () =>
        confirmacao.confirmarCobranca(alvo.id, 'asaas', dados.idExterno),
      ),
    ).toBe('aprovado');
    return dados;
  }

  /** Pedido expirado (cobrança Pix ainda pendente) e encerrado há 3 h. */
  async function expiradoHa3h(alvo: LojaTeste = loja) {
    const dados = await comCobranca(alvo);
    expect(await expirarDepoisDoPrazo(alvo, dados.pedido.id)).toBe('expirado');
    await consultar(
      alvo.id,
      "update pedidos set encerrado_em = now() - interval '3 hours' where id = $1",
      [dados.pedido.id],
    );
    return dados;
  }

  it('pago no Asaas depois da janela de 2 h da reconsulta: o pedido expirado fica pago', async () => {
    const { pedido, idExterno } = await expiradoHa3h();
    asaas.mudarStatus(loja.chave, idExterno, 'RECEIVED');
    expect(await acoes()).toMatchObject({ aprovado: 1 });
    expect(await statusPedido(loja, pedido.id)).toBe('pago');
    expect((await pagamentoDe(loja, pedido.id)).status).toBe('aprovado');
    // De novo: nada muda.
    expect((await acoes()).aprovado).toBeUndefined();
  });

  it('Pix pendente de pedido expirado há mais de 2 h: a sobra é apagada no Asaas e o pagamento cancelado', async () => {
    const { pedido, idExterno } = await expiradoHa3h();
    expect(await acoes()).toMatchObject({ sobra_cancelada: 1 });
    expect(asaas.conta(loja.chave).cobrancas.get(idExterno)!.deleted).toBe(true);
    expect((await pagamentoDe(loja, pedido.id)).status).toBe('cancelado');
  });

  it('pedido expirado há menos de 2 h ou ainda aguardando: a cobrança pendente fica', async () => {
    const recente = await comCobranca();
    expect(await expirarDepoisDoPrazo(loja, recente.pedido.id)).toBe('expirado');
    const aguardando = await comCobranca();
    await acoes();
    for (const { pedido, idExterno } of [recente, aguardando]) {
      expect(asaas.conta(loja.chave).cobrancas.get(idExterno)!.deleted).toBe(false);
      expect((await pagamentoDe(loja, pedido.id)).status).toBe('pendente');
    }
  });

  it('cobrança duplicada com a nossa chave: a pendente é apagada, a original fica', async () => {
    const { pedido, pagamento, idExterno } = await comCobranca();
    const duplicata = asaas.cobrancaDireta(loja.chave, {
      value: 70,
      externalReference: pagamento.chave_idempotencia,
    });
    expect(await acoes()).toMatchObject({ duplicata_cancelada: 1 });
    expect(asaas.conta(loja.chave).cobrancas.get(duplicata)!.deleted).toBe(true);
    expect(asaas.conta(loja.chave).cobrancas.get(idExterno)!.deleted).toBe(false);
    expect(await pagamentoDe(loja, pedido.id)).toMatchObject({
      status: 'pendente',
      id_externo: idExterno,
    });
  });

  it('duplicata paga: só conta (fica para o dono), nada muda', async () => {
    const { pedido, pagamento } = await comCobranca();
    asaas.cobrancaDireta(loja.chave, {
      value: 70,
      externalReference: pagamento.chave_idempotencia,
      status: 'RECEIVED',
    });
    expect(await acoes()).toMatchObject({ duplicata_paga: 1 });
    expect((await pagamentoDe(loja, pedido.id)).status).toBe('pendente');
  });

  it('pagamento sem id externo (resposta perdida): adota o id da cobrança da chave', async () => {
    const { pedido, pagamento, idExterno } = await comCobranca();
    await consultar(loja.id, 'update pagamentos set id_externo = null where id = $1', [
      pagamento.id,
    ]);
    await acoes();
    expect((await pagamentoDe(loja, pedido.id)).id_externo).toBe(idExterno);
  });

  it('estorno feito à mão no Asaas: pagamento estornado no provedor, pedido continua pago', async () => {
    const { pedido, pagamento, idExterno } = await pago();
    asaas.mudarStatus(loja.chave, idExterno, 'REFUNDED');
    expect(await acoes()).toMatchObject({ estornado_fora: 1 });
    const depois = await pagamentoDe(loja, pedido.id);
    expect(depois.status).toBe('estornado');
    expect(depois.estornado_fora_em).not.toBeNull();
    expect(await statusPedido(loja, pedido.id)).toBe('pago');
    const [evento, ...outros] = await eventos(loja, 'pagamento.estornado', pagamento.id);
    expect(outros).toHaveLength(0);
    expect(evento!.dados).toMatchObject({ origem: 'provedor', valorCentavos: TOTAL });
    expect((await acoes()).estornado_fora).toBeUndefined();
    // O painel mostra o estorno feito no provedor.
    const resposta = await pedir('GET', `/painel/pedidos/${pedido.id}`, loja);
    expect(resposta.statusCode).toBe(200);
    const [noPainel] = pedidoDetalhePainelSchema.parse(resposta.json()).pagamentos;
    expect(noPainel).toMatchObject({ status: 'estornado', contestacao: null, estornavel: false });
    expect(noPainel!.estornadoForaEm).not.toBeNull();
  });

  it('chargeback aberto e ganho: contestação aberta, depois ganha; o pagamento fica aprovado', async () => {
    const { pedido, pagamento, idExterno } = await pago();
    asaas.contestar(loja.chave, idExterno);
    expect(await acoes()).toMatchObject({ contestado: 1 });
    expect(await pagamentoDe(loja, pedido.id)).toMatchObject({
      status: 'aprovado',
      contestacao: 'aberta',
    });
    const resposta = await pedir('GET', `/painel/pedidos/${pedido.id}`, loja);
    expect(pedidoDetalhePainelSchema.parse(resposta.json()).pagamentos[0]).toMatchObject({
      contestacao: 'aberta',
    });
    expect(await eventos(loja, 'pagamento.contestado', pagamento.id)).toHaveLength(1);

    asaas.mudarStatus(loja.chave, idExterno, 'RECEIVED');
    expect(await acoes()).toMatchObject({ contestacao_ganha: 1 });
    const depois = await pagamentoDe(loja, pedido.id);
    expect(depois).toMatchObject({ status: 'aprovado', contestacao: 'ganha' });
    expect(depois.contestacao_encerrada_em).not.toBeNull();
    const [encerrada] = await eventos(loja, 'pagamento.contestacao_encerrada', pagamento.id);
    expect(encerrada!.dados).toMatchObject({ desfecho: 'ganha' });
    expect(await statusPedido(loja, pedido.id)).toBe('pago');
  });

  it('chargeback perdido: a contestação vira perdida e o pagamento estornado', async () => {
    const { pedido, pagamento, idExterno } = await pago();
    asaas.contestar(loja.chave, idExterno);
    await acoes();
    asaas.mudarStatus(loja.chave, idExterno, 'REFUNDED');
    expect(await acoes()).toMatchObject({ contestacao_perdida: 1 });
    expect(await pagamentoDe(loja, pedido.id)).toMatchObject({
      status: 'estornado',
      contestacao: 'perdida',
      estornado_fora_em: null,
    });
    const [encerrada] = await eventos(loja, 'pagamento.contestacao_encerrada', pagamento.id);
    expect(encerrada!.dados).toMatchObject({ desfecho: 'perdida' });
    expect(await eventos(loja, 'pagamento.estornado', pagamento.id)).toHaveLength(0);
  });

  it('estorno pedido pelo dono e depois chargeback: o estorno conclui e a contestação fica perdida (revisão A1)', async () => {
    const { pedido, pagamento, idExterno } = await pago();
    // Divergente com o estorno já pedido ao Asaas (como a rota do dono deixaria).
    await consultar(
      loja.id,
      `update pagamentos set divergencia = 'valor', divergente_em = now(),
         valor_recebido_centavos = valor_centavos, estorno_estado = 'solicitado',
         estorno_solicitado_em = now() where id = $1`,
      [pagamento.id],
    );
    asaas.contestar(loja.chave, idExterno);
    expect(await acoes()).toMatchObject({ contestado: 1 });
    asaas.mudarStatus(loja.chave, idExterno, 'REFUNDED');
    expect(await acoes()).toMatchObject({ estornado: 1 });
    const depois = await pagamentoDe(loja, pedido.id);
    expect(depois).toMatchObject({ status: 'estornado', contestacao: 'perdida' });
    expect(depois.contestacao_encerrada_em).not.toBeNull();
    // Fatia 6b: a conclusão do estorno também grava o encerramento da contestação e a auditoria.
    const [encerrada, ...outras] = await eventos(
      loja,
      'pagamento.contestacao_encerrada',
      pagamento.id,
    );
    expect(outras).toHaveLength(0);
    expect(encerrada!.dados).toMatchObject({ desfecho: 'perdida', pedidoId: pedido.id });
    const registros = await consultar<{ acao: string; dados: Record<string, unknown> }>(
      loja.id,
      'select acao, dados from auditoria_loja where alvo = $1 order by criado_em, id',
      [`pagamento:${pagamento.id}`],
    );
    expect(
      registros.find((r) => r.acao === 'pagamento.contestacao_encerrada')?.dados,
    ).toMatchObject({ motivo: 'perdida', status_novo: 'estornado' });
    // Uma nova rodada não grava outro encerramento.
    await acoes();
    expect(await eventos(loja, 'pagamento.contestacao_encerrada', pagamento.id)).toHaveLength(1);
  });

  it('painel: filtros e selos de conciliação na lista, com isolamento entre lojas (fatia 6b)', async () => {
    const lojaC = await novaLoja();
    await ligarAsaas(lojaC);
    const aberta = await pago(lojaC);
    asaas.contestar(lojaC.chave, aberta.idExterno);
    const ganha = await pago(lojaC);
    asaas.contestar(lojaC.chave, ganha.idExterno);
    const fora = await pago(lojaC);
    asaas.mudarStatus(lojaC.chave, fora.idExterno, 'REFUNDED');
    const normal = await pago(lojaC);
    expect(await acoes(lojaC)).toMatchObject({ contestado: 2, estornado_fora: 1 });
    asaas.mudarStatus(lojaC.chave, ganha.idExterno, 'RECEIVED');
    expect(await acoes(lojaC)).toMatchObject({ contestacao_ganha: 1 });

    // Outra loja (outra conta) com o próprio estorno por fora.
    const lojaD = await novaLoja();
    await ligarAsaas(lojaD);
    const daD = await pago(lojaD);
    asaas.mudarStatus(lojaD.chave, daD.idExterno, 'REFUNDED');
    expect(await acoes(lojaD)).toMatchObject({ estornado_fora: 1 });

    const listar = async (alvo: LojaTeste, filtro: string) => {
      const resposta = await pedir('GET', `/painel/pedidos?${filtro}`, alvo);
      expect(resposta.statusCode).toBe(200);
      return listaPedidosPainelRespostaSchema.parse(resposta.json());
    };
    const ids = (lista: { itens: { id: string }[] }) => lista.itens.map((i) => i.id).sort();

    const problema = await listar(lojaC, 'problemaPagamento=true');
    expect(ids(problema)).toEqual([aberta.pedido.id, fora.pedido.id].sort());
    expect(problema.itens.find((i) => i.id === aberta.pedido.id)).toMatchObject({
      contestacaoAberta: true,
      estornadoFora: false,
      status: 'pago',
    });
    expect(problema.itens.find((i) => i.id === fora.pedido.id)).toMatchObject({
      contestacaoAberta: false,
      estornadoFora: true,
      status: 'pago',
    });
    const contestados = await listar(lojaC, 'contestacaoAberta=true&porPagina=1');
    expect(contestados.total).toBe(1);
    expect(contestados.itens[0]!.id).toBe(aberta.pedido.id);
    const semProblema = await listar(lojaC, 'problemaPagamento=false');
    expect(ids(semProblema)).toEqual([ganha.pedido.id, normal.pedido.id].sort());
    expect(semProblema.itens.every((i) => !i.contestacaoAberta && !i.estornadoFora)).toBe(true);

    // O detalhe traz as mesmas flags.
    const detalhe = pedidoDetalhePainelSchema.parse(
      (await pedir('GET', `/painel/pedidos/${aberta.pedido.id}`, lojaC)).json(),
    );
    expect(detalhe).toMatchObject({ contestacaoAberta: true, estornadoFora: false });

    // Isolamento: o filtro de cada loja só traz os próprios pedidos.
    expect(ids(await listar(lojaD, 'problemaPagamento=true'))).toEqual([daD.pedido.id]);
    expect((await listar(lojaD, 'contestacaoAberta=true')).total).toBe(0);
  });

  it('erro de uma cobrança não para as outras; o erro repetível sobe no fim (revisão A1)', async () => {
    const tardio = await expiradoHa3h();
    asaas.mudarStatus(loja.chave, tardio.idExterno, 'RECEIVED');
    const comDuplicata = await comCobranca();
    const duplicata = asaas.cobrancaDireta(loja.chave, {
      value: 70,
      externalReference: comDuplicata.pagamento.chave_idempotencia,
    });
    // O Asaas recusa apagar a duplicata pendente: cancelamento_recusado, repetível.
    asaas.recusarRemocao = true;
    await expect(conciliar()).rejects.toBeInstanceOf(ErroProvedorPagamento);
    // A outra cobrança foi conciliada mesmo assim.
    expect(await statusPedido(loja, tardio.pedido.id)).toBe('pago');
    // A repetição apaga a duplicata.
    expect(await acoes()).toMatchObject({ duplicata_cancelada: 1 });
    expect(asaas.conta(loja.chave).cobrancas.get(duplicata)!.deleted).toBe(true);
  });

  it('webhook de chargeback e de estorno (o consumidor chama confirmarCobranca): mesmo efeito, sem esperar a rodada', async () => {
    const contestada = await pago();
    asaas.contestar(loja.chave, contestada.idExterno);
    const confirmar = (id: string) =>
      comoJob(loja.id, () => confirmacao.confirmarCobranca(loja.id, 'asaas', id));
    expect(await confirmar(contestada.idExterno)).toBe('contestado');
    expect(await confirmar(contestada.idExterno)).toBe('ignorado');

    const estornada = await pago();
    asaas.mudarStatus(loja.chave, estornada.idExterno, 'REFUNDED');
    expect(await confirmar(estornada.idExterno)).toBe('estornado_fora');
  });

  it('isolamento: loja B na mesma conta do Asaas não é afetada pela rodada da A, nem a A pela da B', async () => {
    const lojaB = await novaLoja();
    lojaB.chave = loja.chave;
    await ligarAsaas(lojaB);
    const daB = await pago(lojaB);
    asaas.mudarStatus(loja.chave, daB.idExterno, 'REFUNDED');
    const daA = await pago();
    asaas.mudarStatus(loja.chave, daA.idExterno, 'REFUNDED');

    // A rodada da A vê a cobrança da B (mesma conta), mas não acha a chave na A: nada muda na B.
    await acoes();
    expect((await pagamentoDe(lojaB, daB.pedido.id)).status).toBe('aprovado');
    expect((await pagamentoDe(loja, daA.pedido.id)).status).toBe('estornado');
    // A da B só mexe na B.
    expect(await acoes(lojaB)).toMatchObject({ estornado_fora: 1 });
    expect((await pagamentoDe(lojaB, daB.pedido.id)).status).toBe('estornado');
    expect(await eventos(loja, 'pagamento.estornado', daB.pagamento.id)).toHaveLength(0);
  });

  it('loja sem integração com o provedor: o job não lê nada', async () => {
    const semAsaas = await novaLoja();
    const antes = asaas.requisicoes.length;
    expect(await conciliar(semAsaas)).toEqual({ situacao: 'sem_provedor' });
    expect(asaas.requisicoes.length).toBe(antes);
  });

  it('trava no Redis: duas rodadas da mesma loja ao mesmo tempo, só uma roda', async () => {
    asaas.atrasar(300, 1);
    const [a, b] = await Promise.all([conciliar(), conciliar()]);
    expect([a.situacao, b.situacao].sort()).toEqual(['concluida', 'em_andamento']);
    // Solta a trava ao fim: a próxima roda.
    expect((await conciliar()).situacao).toBe('concluida');
  });

  it('erro do Asaas sobe (a fila repete) e solta a trava', async () => {
    asaas.falhar(503);
    await expect(conciliar()).rejects.toBeInstanceOf(ErroProvedorPagamento);
    expect((await conciliar()).situacao).toBe('concluida');
  });

  it('varredura: a loja com pagamento do Asaas na janela entra na lista', async () => {
    const varredor = app.get(VarredorPedidos, { strict: false });
    expect(await varredor.lojasAConciliar('asaas', 30, 1000)).toContain(loja.id);
    expect(await varredor.lojasAConciliar('nao_existe', 30, 1000)).toEqual([]);
  });

  it('CHECKs recusam estados incoerentes', async () => {
    const { pagamento } = await comCobranca();
    const falha = (sql: string) =>
      consultar(loja.id, sql, [pagamento.id]).then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    // Estornado sem estorno do painel, do provedor nem contestação perdida.
    expect(await falha("update pagamentos set status = 'estornado' where id = $1")).toBe('23514');
    // Contestação aberta de pagamento pendente.
    expect(
      await falha(
        "update pagamentos set contestacao = 'aberta', contestacao_em = now() where id = $1",
      ),
    ).toBe('23514');
    // Estorno no provedor sem o pagamento estornado.
    expect(await falha('update pagamentos set estornado_fora_em = now() where id = $1')).toBe(
      '23514',
    );
    // Contestação sem a data.
    expect(
      await falha(
        "update pagamentos set status = 'aprovado', contestacao = 'aberta' where id = $1",
      ),
    ).toBe('23514');
  });
});
