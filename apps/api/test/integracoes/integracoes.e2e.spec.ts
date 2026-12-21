import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  checkoutConflitoSchema,
  integracaoConflitoSchema,
  integracaoPagamentoRespostaSchema,
  listaIntegracoesRespostaSchema,
  pagamentoVitrineRespostaSchema,
  pedidoRespostaSchema,
  produtoPainelRespostaSchema,
  type IntegracaoPagamentoResposta,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../src/infra/auth/cofre-segredos.js';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { DadosJobEvento } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import {
  cifrarCredenciais,
  CredenciaisIlegiveisError,
} from '../../src/modules/integracoes/credenciais.js';
import { AusenciaIntegracao } from '../../src/modules/integracoes/ausencia-integracao.js';
import { IntegracoesLeitura } from '../../src/modules/integracoes/integracoes.leitura.js';
import { EVENTO_TESTE_SOLICITADO } from '../../src/modules/integracoes/integracoes.service.js';
import { TesteConexaoConsumidor } from '../../src/modules/integracoes/teste-conexao.consumidor.js';
import { FabricasFrete } from '../../src/modules/frete/fabricas-frete.js';
import { FabricasPagamento } from '../../src/modules/pagamentos/fabricas-pagamento.js';
import { ResolvedorProvedorPagamento } from '../../src/modules/pagamentos/resolvedor-provedor-pagamento.js';
import {
  assinarWebhookFalso,
  CABECALHO_ASSINATURA_FALSO,
  chaveWebhookFalso,
} from '../../src/modules/pagamentos/provedor-pagamento-falso.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { ligarFreteFalso } from '../apoio/frete.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Integrações por loja (etapa 5, fatia 1; decisão 0008). Lojas novas, para não mexer na integração
// ativa das lojas da semente, usada pelos outros arquivos em paralelo.
const BASE = '/painel/integracoes';
const FALSO = `${BASE}/pagamento/falso`;
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };

interface LojaTeste {
  id: string;
  subdominio: string;
  dono: string;
  gerente: string;
  operador: string;
}

let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let contexto: ContextoRequisicao;
let consumidor: TesteConexaoConsumidor;
let A: LojaTeste;
let B: LojaTeste;

async function novoUsuario(nome: string): Promise<string> {
  const id = randomUUID();
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    id,
    nome,
    `${id}@teste.local`,
  ]);
  return id;
}

async function novaLoja(): Promise<LojaTeste> {
  const subdominio = `integracoes-${randomUUID().slice(0, 8)}`;
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Integrações', $1, '11222333000181', 'ativa') returning id`,
    [subdominio],
  );
  const id = rows[0]!.id;
  const dono = await novoUsuario('Dono');
  const gerente = await novoUsuario('Gerente');
  const operador = await novoUsuario('Operador');
  for (const [usuario, papel] of [
    [dono, 'dono'],
    [gerente, 'gerente'],
    [operador, 'operador'],
  ] as const) {
    await naLoja(poolPlataforma, id, (c) =>
      c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
        id,
        usuario,
        papel,
      ]),
    );
  }
  return { id, subdominio, dono, gerente, operador };
}

function pedir(
  metodo: 'GET' | 'PUT' | 'POST',
  url: string,
  loja: LojaTeste,
  opcoes: { como?: string; payload?: Record<string, unknown> } = {},
) {
  return app.inject({
    method: metodo,
    url,
    headers: comoLojista(opcoes.como ?? loja.dono, loja.id),
    ...(opcoes.payload !== undefined && { payload: opcoes.payload }),
  });
}

const pagamentoNa = (resposta: { json: () => unknown }) =>
  listaIntegracoesRespostaSchema
    .parse(resposta.json())
    .integracoes.find((i) => i.categoria === 'pagamento');

function integracaoDe(resposta: { statusCode: number; body: string; json: () => unknown }) {
  return integracaoPagamentoRespostaSchema.parse(resposta.json());
}

const consultar = <T extends pg.QueryResultRow>(
  loja: string,
  sql: string,
  valores: unknown[] = [],
) => naLoja(poolApp, loja, async (c) => (await c.query<T>(sql, valores)).rows);

interface LinhaEvento {
  id: string;
  tipo: string;
  agregado_id: string;
  dados: Record<string, unknown>;
}

const pedidosDeTeste = (loja: string) =>
  consultar<LinhaEvento>(
    loja,
    'select id, tipo, agregado_id, dados from outbox_eventos where tipo = $1 order by criado_em, id',
    [EVENTO_TESTE_SOLICITADO],
  );

const paraJob = (tenantId: string, linha: LinhaEvento): DadosJobEvento => ({
  tenantId,
  eventoId: linha.id,
  tipo: linha.tipo,
  agregadoId: linha.agregado_id,
  dados: linha.dados,
});

const rodarTeste = (tenantId: string, linha: LinhaEvento) => {
  const job = paraJob(tenantId, linha);
  return executarJobDaLoja(contexto, job, job.eventoId, () => consumidor.testar(job));
};

/** Conecta, testa (pela fila) e ativa o pagamento falso; o frete falso, direto no banco. */
async function ligarFalso(loja: LojaTeste): Promise<IntegracaoPagamentoResposta> {
  await ligarFreteFalso(poolApp, loja.id);
  expect((await pedir('PUT', FALSO, loja, { payload: {} })).statusCode).toBe(200);
  expect((await pedir('POST', `${FALSO}/testar`, loja)).statusCode).toBe(202);
  const ultimo = (await pedidosDeTeste(loja.id)).at(-1)!;
  expect(await rodarTeste(loja.id, ultimo)).toBe('ok');
  const ativada = await pedir('POST', `${FALSO}/ativar`, loja);
  expect(ativada.statusCode, ativada.body).toBe(200);
  return integracaoDe(ativada);
}

beforeAll(async () => {
  app = await criarApp();
  const banco = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: banco.urlApp, max: 3 });
  poolPlataforma = new pg.Pool({ connectionString: banco.urlPlataforma, max: 2 });
  contexto = app.get(ContextoRequisicao);
  consumidor = new TesteConexaoConsumidor(
    app.get(BancoLoja),
    contexto,
    app.get(IntegracoesLeitura, { strict: false }),
    app.get(FabricasPagamento, { strict: false }),
    app.get(FabricasFrete, { strict: false }),
    app.get(AusenciaIntegracao, { strict: false }),
  );
  A = await novaLoja();
  B = await novaLoja();
});

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
});

describe('integrações: rotas do painel', () => {
  it('loja nova: sem integração; o falso (fora de produção) e o Asaas aparecem como disponíveis', async () => {
    const loja = await novaLoja();
    const resposta = await pedir('GET', BASE, loja);
    expect(resposta.statusCode, resposta.body).toBe(200);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(listaIntegracoesRespostaSchema.parse(resposta.json())).toEqual({
      integracoes: [],
      provedoresPagamento: ['falso', 'asaas'],
      provedoresFrete: ['falso'],
    });
  });

  it('conectar o falso: não testada, configurada, sem credencial na resposta; repetir não muda nada', async () => {
    const loja = await novaLoja();
    const primeira = await pedir('PUT', FALSO, loja, { payload: {} });
    expect(primeira.statusCode, primeira.body).toBe(200);
    expect(integracaoDe(primeira)).toMatchObject({
      categoria: 'pagamento',
      provedor: 'falso',
      ambiente: 'sandbox',
      configurada: true,
      credencialDica: null,
      ativa: false,
      statusConexao: 'nao_testada',
      erroCodigo: null,
      testadaEm: null,
    });
    expect(primeira.body).not.toMatch(/credenciais/i);

    const segunda = await pedir('PUT', FALSO, loja, { payload: {} });
    expect(segunda.statusCode).toBe(200);
    const auditoria = await consultar<{ acao: string }>(
      loja.id,
      "select acao from auditoria_loja where acao like 'integracao.%'",
    );
    expect(auditoria.map((a) => a.acao)).toEqual(['integracao.conectada']);
  });

  it('o falso recusa credenciais e produção; provedor desconhecido é 400', async () => {
    const loja = await novaLoja();
    for (const payload of [{ credenciais: { chave: 'x' } }, { ambiente: 'producao' }]) {
      const resposta = await pedir('PUT', FALSO, loja, { payload });
      expect(resposta.statusCode, JSON.stringify(payload)).toBe(400);
      // O valor recebido nunca volta no erro.
      expect(resposta.body).not.toContain('"x"');
    }
    expect(
      (await pedir('PUT', `${BASE}/pagamento/mercadopago`, loja, { payload: {} })).statusCode,
    ).toBe(400);
  });

  it('ativar exige o teste de conexão com sucesso (409 conexao_nao_testada)', async () => {
    const loja = await novaLoja();
    expect((await pedir('POST', `${FALSO}/ativar`, loja)).statusCode).toBe(404);
    await pedir('PUT', FALSO, loja, { payload: {} });
    const resposta = await pedir('POST', `${FALSO}/ativar`, loja);
    expect(resposta.statusCode).toBe(409);
    expect(integracaoConflitoSchema.parse(resposta.json()).motivo).toBe('conexao_nao_testada');
  });

  it('testar: 202, evento só com ids e marca; o worker grava ok; o evento repetido não faz nada', async () => {
    const loja = await novaLoja();
    await pedir('PUT', FALSO, loja, { payload: {} });
    const pedido = await pedir('POST', `${FALSO}/testar`, loja);
    expect(pedido.statusCode, pedido.body).toBe(202);
    expect(integracaoDe(pedido).statusConexao).toBe('nao_testada');

    const [evento, ...outros] = await pedidosDeTeste(loja.id);
    expect(outros).toHaveLength(0);
    expect(Object.keys(evento!.dados).sort()).toEqual(['integracaoId', 'marca']);

    expect(await rodarTeste(loja.id, evento!)).toBe('ok');
    expect(await rodarTeste(loja.id, evento!)).toBe('ignorado');

    const lida = listaIntegracoesRespostaSchema.parse((await pedir('GET', BASE, loja)).json())
      .integracoes[0]!;
    expect(lida.statusConexao).toBe('ok');
    expect(lida.testadaEm).not.toBeNull();

    const auditoria = await consultar<{ acao: string; ator_tipo: string; dados: unknown }>(
      loja.id,
      "select acao, ator_tipo, dados from auditoria_loja where acao = 'integracao.testada'",
    );
    expect(auditoria).toEqual([
      {
        acao: 'integracao.testada',
        ator_tipo: 'sistema',
        dados: { categoria: 'pagamento', provedor: 'falso', status_novo: 'ok', motivo: null },
      },
    ]);
  });

  it('teto do teste: 10 pedidos por loja e provedor; o 11º é 429 sem evento; outra loja segue', async () => {
    const [loja, outra] = [await novaLoja(), await novaLoja()];
    await pedir('PUT', FALSO, loja, { payload: {} });
    await pedir('PUT', FALSO, outra, { payload: {} });
    for (let i = 0; i < 10; i++) {
      expect((await pedir('POST', `${FALSO}/testar`, loja)).statusCode).toBe(202);
    }
    const barrado = await pedir('POST', `${FALSO}/testar`, loja);
    expect(barrado.statusCode, barrado.body).toBe(429);
    expect(await pedidosDeTeste(loja.id)).toHaveLength(10);
    // Isolamento: o teto de uma loja não afeta a outra.
    expect((await pedir('POST', `${FALSO}/testar`, outra)).statusCode).toBe(202);
  });

  it('pedido de teste antigo (a integração mudou depois) é ignorado', async () => {
    const loja = await novaLoja();
    await pedir('PUT', FALSO, loja, { payload: {} });
    await pedir('POST', `${FALSO}/testar`, loja);
    await pedir('POST', `${FALSO}/testar`, loja);
    const [antigo, novo] = await pedidosDeTeste(loja.id);
    expect(await rodarTeste(loja.id, antigo!)).toBe('ignorado');
    expect(await rodarTeste(loja.id, novo!)).toBe('ok');
  });

  it('ativar e desativar, com auditoria sem segredo; uma ativa por categoria', async () => {
    const loja = await novaLoja();
    const ativada = await ligarFalso(loja);
    expect(ativada).toMatchObject({ ativa: true, statusConexao: 'ok' });
    // Repetir é idempotente.
    expect(integracaoDe(await pedir('POST', `${FALSO}/ativar`, loja)).ativa).toBe(true);

    const desativada = await pedir('POST', `${FALSO}/desativar`, loja);
    expect(desativada.statusCode).toBe(200);
    expect(integracaoDe(desativada).ativa).toBe(false);

    const auditoria = await consultar<{ acao: string; dados: Record<string, unknown> }>(
      loja.id,
      "select acao, dados from auditoria_loja where acao like 'integracao.%' order by criado_em, id",
    );
    expect(auditoria.map((a) => a.acao)).toEqual([
      'integracao.conectada',
      'integracao.teste_solicitado',
      'integracao.testada',
      'integracao.ativada',
      'integracao.desativada',
    ]);
    for (const { dados } of auditoria) {
      expect(Object.keys(dados)).not.toContain('credenciais');
      expect(dados).toMatchObject({ categoria: 'pagamento', provedor: 'falso' });
    }
  });

  it('formas de pagamento: Pix por padrão; o dono altera, com auditoria, sem novo teste', async () => {
    const loja = await novaLoja();
    // Sem a integração: 404.
    expect(
      (await pedir('PUT', `${FALSO}/metodos`, loja, { payload: { metodos: ['pix'] } })).statusCode,
    ).toBe(404);
    const ativada = await ligarFalso(loja);
    expect(ativada).toMatchObject({ metodos: ['pix'], metodosSuportados: ['pix', 'cartao'] });

    // Fora da ordem: grava na ordem do contrato. A integração continua ativa e testada.
    const alterada = await pedir('PUT', `${FALSO}/metodos`, loja, {
      payload: { metodos: ['cartao', 'pix'] },
    });
    expect(alterada.statusCode, alterada.body).toBe(200);
    expect(alterada.headers['cache-control']).toBe('no-store');
    expect(integracaoDe(alterada)).toMatchObject({
      metodos: ['pix', 'cartao'],
      ativa: true,
      statusConexao: 'ok',
    });
    // Repetir não grava de novo; só cartão vale.
    await pedir('PUT', `${FALSO}/metodos`, loja, { payload: { metodos: ['pix', 'cartao'] } });
    const soCartao = await pedir('PUT', `${FALSO}/metodos`, loja, {
      payload: { metodos: ['cartao'] },
    });
    expect(integracaoDe(soCartao).metodos).toEqual(['cartao']);

    // Vazio, repetido, desconhecido ou com campo a mais: 400, nada muda.
    for (const payload of [
      { metodos: [] },
      { metodos: ['pix', 'pix'] },
      { metodos: ['boleto'] },
      { metodos: ['pix'], ativa: false },
      {},
    ]) {
      const resposta = await pedir('PUT', `${FALSO}/metodos`, loja, { payload });
      expect(resposta.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(pagamentoNa(await pedir('GET', BASE, loja))).toMatchObject({ metodos: ['cartao'] });

    const auditoria = await consultar<{ dados: Record<string, unknown> }>(
      loja.id,
      "select dados from auditoria_loja where acao = 'integracao.metodos_alterados' order by criado_em, id",
    );
    expect(auditoria.map((a) => a.dados)).toEqual([
      { categoria: 'pagamento', provedor: 'falso', metodos: ['pix', 'cartao'] },
      { categoria: 'pagamento', provedor: 'falso', metodos: ['cartao'] },
    ]);
  });

  it('só o dono: gerente e operador recebem 403 em todas as rotas', async () => {
    for (const como of [A.gerente, A.operador])
      for (const [metodo, url] of [
        ['GET', BASE],
        ['PUT', FALSO],
        ['PUT', `${FALSO}/metodos`],
        ['POST', `${FALSO}/testar`],
        ['POST', `${FALSO}/ativar`],
        ['POST', `${FALSO}/desativar`],
      ] as const) {
        const resposta = await pedir(metodo, url, A, {
          como,
          ...(metodo === 'PUT' && {
            payload: url.endsWith('/metodos') ? { metodos: ['pix', 'cartao'] } : {},
          }),
        });
        expect(resposta.statusCode, `${metodo} ${url}`).toBe(403);
      }
  });
});

describe('integrações: isolamento entre lojas', () => {
  it('o dono da B não lê nem altera a integração da A', async () => {
    await pedir('PUT', FALSO, A, { payload: {} });
    // Com a loja A no cabeçalho, o dono da B não é membro: 403.
    for (const [metodo, url] of [
      ['GET', BASE],
      ['POST', `${FALSO}/testar`],
      ['POST', `${FALSO}/ativar`],
      ['PUT', `${FALSO}/metodos`],
    ] as const) {
      const resposta = await app.inject({
        method: metodo,
        url,
        headers: comoLojista(B.dono, A.id),
        ...(metodo === 'PUT' && { payload: { metodos: ['cartao'] } }),
      });
      expect(resposta.statusCode, `${metodo} ${url}`).toBe(403);
    }
    // Na própria loja, a B não vê a integração da A.
    const lista = listaIntegracoesRespostaSchema.parse((await pedir('GET', BASE, B)).json());
    expect(lista.integracoes).toEqual([]);
  });

  it('as formas de pagamento da A não mudam as da B', async () => {
    const a = await novaLoja();
    const b = await novaLoja();
    await ligarFalso(a);
    await ligarFalso(b);
    await pedir('PUT', `${FALSO}/metodos`, a, { payload: { metodos: ['cartao'] } });
    expect(pagamentoNa(await pedir('GET', BASE, b))).toMatchObject({ metodos: ['pix'] });
    // Direto no banco, com a loja B na transação, a linha da A não é alterada.
    await consultar(b.id, "update integracoes_loja set metodos = '{pix}'");
    expect(pagamentoNa(await pedir('GET', BASE, a))).toMatchObject({ metodos: ['cartao'] });
  });

  it('a credencial cifrada da A não decifra na linha da B', async () => {
    const cofre = app.get<CofreSegredos>(COFRE_SEGREDOS, { strict: false });
    const leitura = app.get(IntegracoesLeitura, { strict: false });
    const daA = cifrarCredenciais(
      cofre,
      { tenantId: A.id, categoria: 'pagamento', provedor: 'falso' },
      { chaveApi: randomBytes(16).toString('hex') },
    );
    await pedir('PUT', FALSO, B, { payload: {} });
    await consultar(
      B.id,
      "update integracoes_loja set credenciais_cifradas = $1 where provedor = 'falso'",
      [daA],
    );
    await expect(
      contexto.executar(
        { requestId: null, tenantId: B.id, ator: { tipo: 'sistema', id: null }, ip: null },
        () => leitura.doProvedor(B.id, 'pagamento', 'falso'),
      ),
    ).rejects.toBeInstanceOf(CredenciaisIlegiveisError);
    // Para o resto da API, credencial ilegível é "sem integração" (404 no webhook, 409 no checkout).
    const resolvedor = app.get(ResolvedorProvedorPagamento, { strict: false });
    expect(
      await contexto.executar(
        { requestId: null, tenantId: B.id, ator: { tipo: 'sistema', id: null }, ip: null },
        () => resolvedor.daLoja(B.id, 'falso'),
      ),
    ).toBeNull();
    // O teste de conexão registra a falha sem o motivo cru.
    await pedir('POST', `${FALSO}/testar`, B);
    expect(await rodarTeste(B.id, (await pedidosDeTeste(B.id)).at(-1)!)).toBe('falhou');
    const [linha] = await consultar<{ status_conexao: string; erro_codigo: string }>(
      B.id,
      "select status_conexao, erro_codigo from integracoes_loja where provedor = 'falso'",
    );
    expect(linha).toEqual({ status_conexao: 'falhou', erro_codigo: 'credenciais_ilegiveis' });
  });
});

describe('integrações: efeito no checkout e no webhook', () => {
  let momento = Date.now();

  function vitrine(
    loja: LojaTeste,
    metodo: 'POST',
    caminho: string,
    corpo: unknown,
    extra: { token?: string; chave?: string } = {},
  ) {
    const texto = JSON.stringify(corpo);
    momento = Math.max(Date.now(), momento + 1);
    return app.inject({
      method: metodo,
      url: caminho,
      headers: {
        ...comoVitrine(hostDaLoja(loja.subdominio), metodo, caminho, {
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

  async function finalizar(loja: LojaTeste, metodoPagamento: 'pix' | 'cartao' = 'pix') {
    const produto = await pedir('POST', '/painel/produtos', loja, {
      payload: {
        nome: `Integração ${randomUUID().slice(0, 8)}`,
        status: 'ativo',
        variacoes: [{ custoCentavos: 1000, ...MEDIDAS, precoCentavos: 5000, estoqueInicial: 5 }],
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
      { token },
    );
    expect(item.statusCode, item.body).toBe(200);
    const chave = randomUUID();
    return vitrine(
      loja,
      'POST',
      '/vitrine/checkout',
      {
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
        metodoPagamento,
        totalEsperadoCentavos: 7000,
      },
      { token, chave },
    );
  }

  it('sem integração ativa, o checkout responde 409 pagamento_indisponivel; ativa, cria o pedido', async () => {
    const loja = await novaLoja();
    const sem = await finalizar(loja);
    expect(sem.statusCode, sem.body).toBe(409);
    expect(checkoutConflitoSchema.parse(sem.json()).motivo).toBe('pagamento_indisponivel');

    await ligarFalso(loja);
    const com = await finalizar(loja);
    expect(com.statusCode, com.body).toBe(201);

    // Desativada: volta a recusar.
    await pedir('POST', `${FALSO}/desativar`, loja);
    expect((await finalizar(loja)).statusCode).toBe(409);
  });

  it('com pagamento e sem frete ativo, o checkout responde 409 frete_indisponivel', async () => {
    const loja = await novaLoja();
    await ligarFalso(loja);
    await consultar(loja.id, "update integracoes_loja set ativa = false where categoria = 'frete'");
    const sem = await finalizar(loja);
    expect(sem.statusCode, sem.body).toBe(409);
    expect(checkoutConflitoSchema.parse(sem.json()).motivo).toBe('frete_indisponivel');
  });

  it('cartão só quando a integração ativa o aceita (409 metodo_indisponivel); Pix pode ser desligado', async () => {
    const loja = await novaLoja();
    // Sem integração, o motivo continua pagamento_indisponivel.
    const sem = await finalizar(loja, 'cartao');
    expect(checkoutConflitoSchema.parse(sem.json()).motivo).toBe('pagamento_indisponivel');

    await ligarFalso(loja);
    const recusado = await finalizar(loja, 'cartao');
    expect(recusado.statusCode, recusado.body).toBe(409);
    expect(checkoutConflitoSchema.parse(recusado.json()).motivo).toBe('metodo_indisponivel');

    await pedir('PUT', `${FALSO}/metodos`, loja, { payload: { metodos: ['cartao'] } });
    const cartao = await finalizar(loja, 'cartao');
    expect(cartao.statusCode, cartao.body).toBe(201);
    const pedido = pedidoRespostaSchema.parse(cartao.json());
    expect(pedido.metodoPagamento).toBe('cartao');
    // Reserva de 30 min no cartão (página externa do provedor).
    expect(Date.parse(pedido.expiraEm) - Date.parse(pedido.criadoEm)).toBeGreaterThan(29 * 60_000);
    const pix = await finalizar(loja, 'pix');
    expect(checkoutConflitoSchema.parse(pix.json()).motivo).toBe('metodo_indisponivel');
  });

  it('formas de pagamento da vitrine seguem o painel na hora (sem cache)', async () => {
    const loja = await novaLoja();
    const metodos = async () => {
      momento = Math.max(Date.now(), momento + 1);
      const resposta = await app.inject({
        method: 'GET',
        url: '/vitrine/pagamento',
        headers: comoVitrine(hostDaLoja(loja.subdominio), 'GET', '/vitrine/pagamento', {
          ip: ipAleatorio(),
          momento,
        }),
      });
      expect(resposta.statusCode, resposta.body).toBe(200);
      return pagamentoVitrineRespostaSchema.parse(resposta.json()).metodos;
    };
    expect(await metodos()).toEqual([]);
    await ligarFalso(loja);
    expect(await metodos()).toEqual(['pix']);
    const alterado = await pedir('PUT', `${FALSO}/metodos`, loja, {
      payload: { metodos: ['pix', 'cartao'] },
    });
    expect(alterado.statusCode, alterado.body).toBe(200);
    expect(await metodos()).toEqual(['pix', 'cartao']);
    await pedir('POST', `${FALSO}/desativar`, loja);
    expect(await metodos()).toEqual([]);
  });

  it('webhook do falso: 404 para loja sem a integração; aceito com ela, mesmo desativada', async () => {
    const loja = await novaLoja();
    const enviar = () => {
      const bruto = JSON.stringify({ eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` });
      return app.inject({
        method: 'POST',
        url: `/webhooks/pagamentos/falso/${loja.id}`,
        headers: {
          'content-type': 'application/json',
          [CABECALHO_ASSINATURA_FALSO]: assinarWebhookFalso(
            chaveWebhookFalso(process.env.CHAVE_HMAC!),
            loja.id,
            Buffer.from(bruto),
          ),
        },
        payload: bruto,
        remoteAddress: ipAleatorio(),
      });
    };
    expect((await enviar()).statusCode).toBe(404);
    await ligarFalso(loja);
    await pedir('POST', `${FALSO}/desativar`, loja);
    // Cobranças antigas continuam confirmáveis depois de desligar ou trocar de provedor.
    expect((await enviar()).statusCode).toBe(200);
  });

  it('as lojas da semente já vêm com o falso ativo', async () => {
    const lista = listaIntegracoesRespostaSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: BASE,
          headers: comoLojista(SEMENTE.lojistas.donoAurora.id, SEMENTE.lojas.aurora.id),
        })
      ).json(),
    );
    expect(lista.integracoes).toMatchObject([
      { categoria: 'frete', provedor: 'falso', ativa: true, statusConexao: 'ok' },
      {
        categoria: 'pagamento',
        provedor: 'falso',
        ativa: true,
        statusConexao: 'ok',
        metodos: ['pix', 'cartao'],
      },
    ]);
  });
});
