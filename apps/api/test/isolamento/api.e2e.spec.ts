import { randomUUID } from 'node:crypto';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  acessoAssistidoIniciadoSchema,
  CABECALHO_ACESSO_ASSISTIDO,
  documentoLojaRespostaSchema,
  listaAuditoriaRespostaSchema,
  listaLojasRespostaSchema,
  lojaPainelRespostaSchema,
  lojaRespostaSchema,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  METADADO_PUBLICA,
  METADADO_TIPO_ACESSO,
  type TipoAcesso,
} from '../../src/infra/auth/metadados.js';
import { GuardLojista } from '../../src/infra/auth/guard-lojista.js';
import { GuardSessaoLojista } from '../../src/infra/auth/guard-sessao-lojista.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { GuardEquipe } from '../../src/infra/plataforma/guard-equipe.js';
import { GuardVitrine } from '../../src/modules/vitrine/guard-vitrine.js';
import {
  comoEquipe,
  comoLojista,
  criarApp,
  ORIGEM_MASTER,
  ORIGEM_PAINEL,
  origemDaRota,
} from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';

// Itens 3 e 7 da seção 5: todas as rotas autenticadas como A tentando dados da B (403/404),
// rotas do Master fechadas para lojistas e toda ação do Master auditada.
type Linha = Record<string, unknown>;
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;
const donoA = SEMENTE.lojistas.donoAurora.id;
const operadorA = SEMENTE.lojistas.operadorAurora.id;
const admin = SEMENTE.equipe.administrador.id;
const suporte = SEMENTE.equipe.suporte.id;
const inativo = SEMENTE.equipe.administradorInativo.id;
const financeiro = SEMENTE.equipe.financeiro.id;
const somenteLeitura = SEMENTE.equipe.somenteLeitura.id;

interface Rota {
  metodo: string;
  caminho: string;
  acesso: TipoAcesso | 'publica' | null;
  guards: unknown[];
}

let app: NestFastifyApplication;
let poolPlataforma: pg.Pool;
let idAuditoriaDeB: string;
/** Versão do tema gravada só na loja B (os parâmetros `:versao` são números, não ids). */
const VERSAO_TEMA_DE_B = 1_900_000_000;

/** Lista as rotas a partir dos controllers registrados: rota nova entra sozinha nos testes. */
function rotasRegistradas(): Rota[] {
  const reflector = app.get(Reflector);
  const rotas: Rota[] = [];
  for (const modulo of app.get(ModulesContainer).values()) {
    for (const { metatype } of modulo.controllers.values()) {
      if (!metatype) continue;
      const controller = metatype as new (...args: never[]) => object;
      const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      const prototipo = controller.prototype as Record<string, unknown>;
      for (const nome of Object.getOwnPropertyNames(prototipo)) {
        const handler = prototipo[nome];
        if (nome === 'constructor' || typeof handler !== 'function') continue;
        const caminho = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (caminho === undefined) continue;
        const metodo = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        const alvos = [handler, controller];
        const acesso = reflector.getAllAndOverride<boolean>(METADADO_PUBLICA, alvos)
          ? 'publica'
          : (reflector.getAllAndOverride<TipoAcesso | undefined>(METADADO_TIPO_ACESSO, alvos) ??
            null);
        rotas.push({
          metodo: metodo!,
          caminho: `/${[base, caminho].filter((p) => p && p !== '/').join('/')}`.replace(
            /\/+/g,
            '/',
          ),
          acesso,
          guards: [
            ...((Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[] | undefined) ?? []),
            ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[] | undefined) ?? []),
          ],
        });
      }
    }
  }
  return rotas;
}

/** Negações de lojista gravadas na auditoria da plataforma para um x-request-id. */
async function negacaoDaRequisicao(requestId: string): Promise<Linha[]> {
  const { rows } = await naLoja(poolPlataforma, null, (c) =>
    c.query<Linha>(
      `select ator_tipo, ator_id, alvo, dados from auditoria_plataforma
        where acao = 'acesso.negado' and request_id = $1`,
      [requestId],
    ),
  );
  return rows;
}

/** Rotas do painel que dependem da loja (x-loja), conferidas pelo GuardLojista. */
function rotasDeLoja(): Rota[] {
  return rotasRegistradas().filter(
    (r) => r.acesso === 'lojista' && r.guards.includes(GuardLojista),
  );
}

function novoRequestId(): string {
  return `teste-${randomUUID()}`;
}

function preencher(caminho: string, id: string): string {
  return caminho.replace(/:([a-zA-Z]+)/g, (_, nome: string) =>
    nome === 'versao' ? String(VERSAO_TEMA_DE_B) : id,
  );
}

beforeAll(async () => {
  app = await criarApp();
  poolPlataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
  // Uma ação da equipe na loja A (para o histórico) e um id de registro da loja B.
  await naLoja(poolPlataforma, A, (c) =>
    c.query<Linha>(
      `insert into auditoria_loja (tenant_id, ator_tipo, ator_id, acao) values ($1, 'equipe', $2, 'frete.configurado')`,
      [A, suporte],
    ),
  );
  idAuditoriaDeB = await naLoja(poolPlataforma, B, async (c) => {
    const { rows } = await c.query<{ id: string }>('select id from auditoria_loja limit 1');
    return rows[0]!.id;
  });
  // Só o papel da API grava no histórico do tema (a semente já publicou o tema da B).
  const poolApp = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 1 });
  try {
    await naLoja(poolApp, B, (c) =>
      c.query(
        `insert into temas_loja_versoes (tenant_id, versao, tema)
         select tenant_id, $2, publicado from temas_loja where tenant_id = $1`,
        [B, VERSAO_TEMA_DE_B],
      ),
    );
  } finally {
    await poolApp.end();
  }
});

afterAll(async () => {
  await app?.close();
  await poolPlataforma?.end();
});

describe('isolamento: rotas da API', () => {
  it('toda rota declara o acesso (@Publica, @AcessoLojista ou @AcessoEquipe)', () => {
    const rotas = rotasRegistradas();
    expect(rotas.length).toBeGreaterThan(5);
    expect(rotas.filter((r) => r.acesso === null)).toEqual([]);
  });

  it('toda rota de lojista ou equipe tem o guard correspondente (não só o metadado)', () => {
    const esperado: Record<TipoAcesso, unknown[]> = {
      lojista: [GuardLojista, GuardSessaoLojista],
      equipe: [GuardEquipe],
    };
    const semGuard = rotasRegistradas()
      .filter((r) => r.acesso === 'lojista' || r.acesso === 'equipe')
      .filter((r) => !esperado[r.acesso as TipoAcesso].some((guard) => r.guards.includes(guard)))
      .map((r) => `${r.metodo} ${r.caminho}`);
    expect(semGuard).toEqual([]);
  });

  it('toda rota /vitrine passa pelo GuardVitrine (pública só para a loja assinada)', () => {
    const vitrine = rotasRegistradas().filter((r) => r.caminho.startsWith('/vitrine'));
    expect(vitrine.length).toBeGreaterThan(0);
    expect(
      vitrine
        .filter((r) => !r.guards.includes(GuardVitrine))
        .map((r) => `${r.metodo} ${r.caminho}`),
    ).toEqual([]);
  });

  it('sem autenticação, toda rota não pública responde 401', async () => {
    for (const rota of rotasRegistradas().filter((r) => r.acesso !== 'publica')) {
      const resposta = await app.inject({
        method: rota.metodo as 'GET',
        url: preencher(rota.caminho, B),
        headers: { origin: origemDaRota(rota.caminho) },
      });
      expect(resposta.statusCode, `${rota.metodo} ${rota.caminho}`).toBe(401);
    }
  });

  it('lojista de A pedindo a loja B em qualquer rota do painel recebe 403, auditado', async () => {
    for (const rota of rotasDeLoja()) {
      const requestId = novoRequestId();
      const resposta = await app.inject({
        method: rota.metodo as 'GET',
        url: preencher(rota.caminho, idAuditoriaDeB),
        headers: { ...comoLojista(donoA, B), 'x-request-id': requestId },
      });
      const rotulo = `${rota.metodo} ${rota.caminho}`;
      expect(resposta.statusCode, rotulo).toBe(403);
      expect(await negacaoDaRequisicao(requestId), rotulo).toEqual([
        {
          ator_tipo: 'lojista',
          ator_id: donoA,
          alvo: rotulo,
          dados: { motivo: 'sem_vinculo', loja_pedida: B },
        },
      ]);
    }
  });

  it('lojista de A na própria loja, com ids da B, recebe 404 e nunca dado da B', async () => {
    for (const rota of rotasDeLoja()) {
      const resposta = await app.inject({
        method: rota.metodo as 'GET',
        url: preencher(rota.caminho, idAuditoriaDeB),
        headers: comoLojista(donoA, A),
      });
      const rotulo = `${rota.metodo} ${rota.caminho}`;
      if (rota.metodo !== 'GET') {
        // Escrita sem corpo: a validação pode responder 400 antes do 404. Nunca sucesso nem dado
        // da B; o isolamento das escritas com corpo válido está em test/catalogo/*.e2e.spec.ts.
        expect([400, 404], rotulo).toContain(resposta.statusCode);
        expect(resposta.body, rotulo).not.toContain(B);
      } else if (rota.caminho.includes(':')) {
        expect(resposta.statusCode, rotulo).toBe(404);
      } else {
        expect(resposta.statusCode, rotulo).toBe(200);
        expect(resposta.body, rotulo).not.toContain(B);
      }
    }
  });

  it('com acesso assistido à loja A: a B em qualquer rota dá 403, e ids da B na A dão 404', async () => {
    const inicio = await app.inject({
      method: 'POST',
      url: `/master/lojas/${A}/acesso-assistido`,
      headers: comoEquipe(suporte),
      payload: { motivo: 'investigacao' },
    });
    expect(inicio.statusCode, inicio.body).toBe(201);
    const { id } = acessoAssistidoIniciadoSchema.parse(inicio.json());
    const pedir = (rota: Rota, loja: string, requestId = novoRequestId()) =>
      app.inject({
        method: rota.metodo as 'GET',
        url: preencher(rota.caminho, idAuditoriaDeB),
        headers: {
          ...comoEquipe(suporte),
          origin: ORIGEM_PAINEL,
          'x-loja': loja,
          [CABECALHO_ACESSO_ASSISTIDO]: id,
          'x-request-id': requestId,
        },
      });
    for (const rota of rotasDeLoja()) {
      const rotulo = `${rota.metodo} ${rota.caminho}`;
      const requestId = novoRequestId();
      expect((await pedir(rota, B, requestId)).statusCode, rotulo).toBe(403);
      expect(await negacaoDaRequisicao(requestId), rotulo).toMatchObject([
        { ator_tipo: 'equipe', ator_id: suporte, alvo: rotulo, dados: { loja_id: B } },
      ]);

      if (rota.caminho.endsWith('/acesso-assistido/encerrar')) continue;
      const resposta = await pedir(rota, A);
      expect(resposta.body, rotulo).not.toContain(B);
      // Preferência pessoal do dono.
      if (rota.caminho === '/painel/conta/avisos') expect(resposta.statusCode).toBe(403);
      else if (rota.metodo !== 'GET') expect([400, 404], rotulo).toContain(resposta.statusCode);
      else expect(resposta.statusCode, rotulo).toBe(rota.caminho.includes(':') ? 404 : 200);
    }
  });

  it('loja inválida no cabeçalho responde 400 com mensagem genérica', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/painel/loja',
      headers: comoLojista(donoA, 'nao-e-uuid'),
    });
    expect(resposta.statusCode).toBe(400);
    expect(resposta.body).not.toMatch(/uuid|postgres|syntax/i);
  });

  it('sessão de lojista não autentica nas rotas do Master (401)', async () => {
    for (const rota of rotasRegistradas().filter((r) => r.acesso === 'equipe')) {
      const resposta = await app.inject({
        method: rota.metodo as 'GET',
        url: preencher(rota.caminho, A),
        headers: { ...comoLojista(donoA, A), origin: ORIGEM_MASTER },
      });
      expect(resposta.statusCode, `${rota.metodo} ${rota.caminho}`).toBe(401);
    }
  });

  it('sessão da equipe não autentica nas rotas do painel do lojista (401)', async () => {
    for (const rota of rotasRegistradas().filter((r) => r.acesso === 'lojista')) {
      const resposta = await app.inject({
        method: rota.metodo as 'GET',
        url: preencher(rota.caminho, A),
        headers: { ...comoEquipe(admin), 'x-loja': A, origin: ORIGEM_PAINEL },
      });
      expect(resposta.statusCode, `${rota.metodo} ${rota.caminho}`).toBe(401);
    }
  });

  it('operador não vê o histórico da loja (permissão do papel), auditado', async () => {
    const requestId = novoRequestId();
    const resposta = await app.inject({
      method: 'GET',
      url: '/painel/auditoria',
      headers: { ...comoLojista(operadorA, A), 'x-request-id': requestId },
    });
    expect(resposta.statusCode).toBe(403);
    expect(await negacaoDaRequisicao(requestId)).toMatchObject([
      { ator_id: operadorA, dados: { motivo: 'sem_permissao', loja_pedida: A } },
    ]);
  });

  it('no histórico, a equipe aparece só como "equipe de suporte", sem id', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/painel/auditoria?porPagina=100',
      headers: comoLojista(donoA, A),
    });
    expect(resposta.statusCode).toBe(200);
    const { itens } = listaAuditoriaRespostaSchema.parse(resposta.json());
    const daEquipe = itens.find((i) => i.acao === 'frete.configurado');
    expect(daEquipe).toMatchObject({ autor: 'equipe_suporte', autorId: null });
    expect(resposta.body).not.toContain(suporte);
  });
});

// Etapa 4c, fatia 1: pedido real da B, pedido pelo dono da A na própria loja.
describe('isolamento: pedidos no painel', () => {
  let poolApp: pg.Pool;
  let pedidoDeB: string;
  let numeroDeB: number;

  beforeAll(async () => {
    poolApp = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 2 });
    const sufixo = randomUUID().slice(0, 8);
    ({ pedidoDeB, numeroDeB } = await naLoja(poolApp, B, async (c) => {
      const { rows: produto } = await c.query<{ id: string }>(
        `insert into produtos (tenant_id, nome, slug) values ($1, 'Bolsa', $2) returning id`,
        [B, `bolsa-${sufixo}`],
      );
      const { rows: variacao } = await c.query<{ id: string }>(
        `insert into variacoes (tenant_id, produto_id, sku, assinatura, preco_centavos)
         values ($1, $2, $3, '', 9000) returning id`,
        [B, produto[0]!.id, `BOL-${sufixo}`],
      );
      // Número alto e único: não colide com a numeração dos outros arquivos.
      const numero = 900_000 + Math.floor(Math.random() * 99_999);
      const { rows: pedido } = await c.query<{ id: string }>(
        `insert into pedidos (tenant_id, numero, metodo_pagamento, subtotal_centavos, frete_centavos,
           total_centavos, cliente_email, cliente_nome, cliente_cpf, cliente_telefone,
           endereco_entrega, chave_idempotencia, hash_corpo, carrinho_resumo, expira_em)
         values ($1, $2, 'pix', 9000, 0, 9000, 'cliente@brisa.teste', 'Cliente da Brisa',
           '52998224725', '11987654321', $3, $4, $5, $5, now() + interval '30 minutes')
         returning id`,
        [
          B,
          numero,
          JSON.stringify({
            cep: '01310100',
            logradouro: 'Rua B',
            numero: '1',
            bairro: 'Centro',
            cidade: 'São Paulo',
            uf: 'SP',
          }),
          randomUUID(),
          'c'.repeat(64),
        ],
      );
      await c.query(
        `insert into pedido_itens (tenant_id, pedido_id, variacao_id, produto_nome,
           variacao_descricao, preco_unitario_centavos, quantidade, total_centavos)
         values ($1, $2, $3, 'Bolsa', '', 9000, 1, 9000)`,
        [B, pedido[0]!.id, variacao[0]!.id],
      );
      return { pedidoDeB: pedido[0]!.id, numeroDeB: numero };
    }));
  });

  afterAll(() => poolApp?.end());

  it('o dono da A não vê o pedido da B na lista, nem filtrando pelo número dele', async () => {
    for (const consulta of ['', `?numero=${numeroDeB}`, '?porPagina=100']) {
      const resposta = await app.inject({
        method: 'GET',
        url: `/painel/pedidos${consulta}`,
        headers: comoLojista(donoA, A),
      });
      expect(resposta.statusCode, consulta).toBe(200);
      expect(resposta.body, consulta).not.toContain(pedidoDeB);
      expect(resposta.body, consulta).not.toContain('Cliente da Brisa');
    }
  });

  it('o detalhe do pedido da B responde 404 para o dono da A', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/painel/pedidos/${pedidoDeB}`,
      headers: comoLojista(donoA, A),
    });
    expect(resposta.statusCode).toBe(404);
    expect(resposta.body).not.toContain('Brisa');
  });
});

describe('Master: lojas', () => {
  const documento = '52998224725';

  async function cadastrar(subdominio: string, quem: string = admin) {
    return app.inject({
      method: 'POST',
      url: '/master/lojas',
      headers: comoEquipe(quem),
      payload: {
        nome: 'Loja de Teste',
        subdominio,
        documento,
        dono: { nome: 'Dona de Teste', email: `dona-${subdominio}@teste.exemplo` },
      },
    });
  }

  it('administrador cadastra a loja como pendente, com auditoria na própria loja', async () => {
    const subdominio = `teste-${randomUUID().slice(0, 8)}`;
    const resposta = await cadastrar(subdominio);
    expect(resposta.statusCode).toBe(201);
    const loja = lojaRespostaSchema.parse(resposta.json());
    expect(loja).toMatchObject({
      subdominio,
      status: 'pendente',
      ativadaEm: null,
      documentoMascarado: '***.982.247-**',
    });
    expect(resposta.body).not.toContain(documento);

    const { rows } = await naLoja(poolPlataforma, loja.id, (c) =>
      c.query<Linha>(
        `select ator_tipo, ator_id, acao, dados, request_id from auditoria_loja where acao = 'loja.cadastrada'`,
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ator_tipo: 'equipe', ator_id: admin, acao: 'loja.cadastrada' });
    expect(rows[0]!.request_id).toBeTruthy();
    expect(JSON.stringify(rows[0]!.dados)).not.toContain(documento);
  });

  it('subdomínio repetido responde 409; reservado ou inválido, 400', async () => {
    expect((await cadastrar('aurora')).statusCode).toBe(409);
    expect((await cadastrar('painel')).statusCode).toBe(400);
    expect((await cadastrar('Não Vale')).statusCode).toBe(400);
  });

  it('suporte e usuário inativo não cadastram (403), e a negação fica auditada', async () => {
    expect((await cadastrar(`teste-${randomUUID().slice(0, 8)}`, suporte)).statusCode).toBe(403);
    expect((await cadastrar(`teste-${randomUUID().slice(0, 8)}`, inativo)).statusCode).toBe(403);
    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<Linha>(
        `select ator_id, dados from auditoria_plataforma where acao = 'acesso.negado' and ator_id = any($1)`,
        [[suporte, inativo]],
      ),
    );
    expect(rows.map((r) => r.dados)).toEqual(
      expect.arrayContaining([{ motivo: 'sem_permissao' }, { motivo: 'usuario_inativo' }]),
    );
  });

  it('ativar é idempotente, mesmo em paralelo: um único evento loja.ativada no outbox', async () => {
    const criada = lojaRespostaSchema.parse(
      (await cadastrar(`teste-${randomUUID().slice(0, 8)}`)).json(),
    );
    const respostas = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.inject({
          method: 'POST',
          url: `/master/lojas/${criada.id}/ativar`,
          headers: comoEquipe(admin),
        }),
      ),
    );
    for (const resposta of respostas) {
      expect(resposta.statusCode).toBe(200);
      expect(lojaRespostaSchema.parse(resposta.json()).status).toBe('ativa');
      expect(resposta.body).not.toContain(documento);
    }
    const eventos = await naLoja(poolPlataforma, criada.id, async (c) => {
      const { rows } = await c.query<Linha>(
        `select tipo, agregado_id from outbox_eventos where tipo <> 'convite.criado'`,
      );
      return rows;
    });
    expect(eventos).toEqual([{ tipo: 'loja.ativada', agregado_id: criada.id }]);
    const ativacoes = await naLoja(poolPlataforma, criada.id, async (c) => {
      const { rows } = await c.query<Linha>(
        `select dados from auditoria_loja where acao = 'loja.ativada'`,
      );
      return rows;
    });
    expect(ativacoes).toHaveLength(1);
  });

  it('ativar loja inexistente responde 404; id inválido, 400', async () => {
    const inexistente = await app.inject({
      method: 'POST',
      url: `/master/lojas/${randomUUID()}/ativar`,
      headers: comoEquipe(admin),
    });
    expect(inexistente.statusCode).toBe(404);
    const invalido = await app.inject({
      method: 'POST',
      url: '/master/lojas/abc/ativar',
      headers: comoEquipe(admin),
    });
    expect(invalido.statusCode).toBe(400);
  });

  it('busca por documento mascara o CPF e audita sem guardar o termo buscado', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/master/lojas?busca=${documento}`,
      headers: comoEquipe(suporte),
    });
    expect(resposta.statusCode).toBe(200);
    const lista = listaLojasRespostaSchema.parse(resposta.json());
    expect(lista.total).toBeGreaterThan(0);
    expect(resposta.body).not.toContain(documento);
    expect(lista.itens[0]!.documentoMascarado).toBe('***.982.247-**');

    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<Linha>(
        `select dados from auditoria_plataforma where acao = 'lojas.listadas' and ator_id = $1`,
        [suporte],
      ),
    );
    expect(rows.at(-1)!.dados).toMatchObject({ busca_tipo: 'documento' });
    expect(JSON.stringify(rows)).not.toContain(documento);
  });

  it('detalhe traz o CPF mascarado (CNPJ inteiro) e fica auditado', async () => {
    const comCpf = lojaRespostaSchema.parse(
      (await cadastrar(`teste-${randomUUID().slice(0, 8)}`)).json(),
    );
    const resposta = await app.inject({
      method: 'GET',
      url: `/master/lojas/${comCpf.id}`,
      headers: comoEquipe(admin),
    });
    expect(resposta.statusCode).toBe(200);
    expect(lojaRespostaSchema.parse(resposta.json()).documentoMascarado).toBe('***.982.247-**');
    expect(resposta.body).not.toContain(documento);

    const comCnpj = await app.inject({
      method: 'GET',
      url: `/master/lojas/${A}`,
      headers: comoEquipe(suporte),
    });
    expect(lojaRespostaSchema.parse(comCnpj.json()).documentoMascarado).toBe('11.222.333/0001-81');

    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<Linha>(
        `select 1 from auditoria_plataforma where acao = 'loja.consultada' and alvo = $1 and ator_id = $2`,
        [`loja:${A}`, suporte],
      ),
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it('administrador e financeiro revelam o documento completo, com auditoria sem o documento', async () => {
    const loja = lojaRespostaSchema.parse(
      (await cadastrar(`teste-${randomUUID().slice(0, 8)}`)).json(),
    );
    for (const quem of [admin, financeiro]) {
      const resposta = await app.inject({
        method: 'GET',
        url: `/master/lojas/${loja.id}/documento`,
        headers: comoEquipe(quem),
      });
      expect(resposta.statusCode).toBe(200);
      expect(resposta.headers['cache-control']).toBe('no-store');
      expect(documentoLojaRespostaSchema.parse(resposta.json())).toEqual({ documento });
    }
    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<Linha>(
        `select ator_id, dados from auditoria_plataforma where acao = 'loja.documento_revelado' and alvo = $1`,
        [`loja:${loja.id}`],
      ),
    );
    expect(rows.map((r) => r.ator_id).sort()).toEqual([admin, financeiro].sort());
    expect(JSON.stringify(rows)).not.toContain(documento);
  });

  it('suporte e somente_leitura não revelam o documento (403), e a negação fica auditada', async () => {
    for (const quem of [suporte, somenteLeitura]) {
      const resposta = await app.inject({
        method: 'GET',
        url: `/master/lojas/${A}/documento`,
        headers: comoEquipe(quem),
      });
      expect(resposta.statusCode).toBe(403);
      expect(resposta.body).not.toContain(SEMENTE.lojas.aurora.documento);
    }
    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<Linha>(
        `select ator_id from auditoria_plataforma
          where acao = 'acesso.negado' and alvo = 'GET /master/lojas/:id/documento' and ator_id = any($1)`,
        [[suporte, somenteLeitura]],
      ),
    );
    expect(new Set(rows.map((r) => r.ator_id))).toEqual(new Set([suporte, somenteLeitura]));
  });

  it('revelar documento de loja inexistente responde 404 (auditado); id inválido, 400', async () => {
    const id = randomUUID();
    const inexistente = await app.inject({
      method: 'GET',
      url: `/master/lojas/${id}/documento`,
      headers: comoEquipe(financeiro),
    });
    expect(inexistente.statusCode).toBe(404);
    const invalido = await app.inject({
      method: 'GET',
      url: '/master/lojas/abc/documento',
      headers: comoEquipe(financeiro),
    });
    expect(invalido.statusCode).toBe(400);
    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<Linha>(
        `select dados from auditoria_plataforma where acao = 'loja.documento_revelado' and alvo = $1`,
        [`loja:${id}`],
      ),
    );
    expect(rows).toEqual([{ dados: { total: 0 } }]);
  });
});

// Decisão de 15/12/2026 (doc 0002): loja suspensa bloqueia o painel; pendente continua acessível.
describe('painel: status da loja', () => {
  const lojista = randomUUID();
  const intruso = randomUUID();
  let loja: string;

  async function criarLoja(status: 'pendente' | 'suspensa'): Promise<string> {
    const sufixo = randomUUID().slice(0, 8);
    const { rows } = await poolPlataforma.query<{ id: string }>(
      `insert into tenants (nome, subdominio, documento, status, suspensa_em, motivo_suspensao)
       values ($1, $2, '52998224725', $3, case when $3 = 'suspensa' then now() end,
         case when $3 = 'suspensa' then 'outro' end)
       returning id`,
      [`Loja ${status}`, `status-${sufixo}`, status],
    );
    const id = rows[0]!.id;
    await naLoja(poolPlataforma, id, (c) =>
      c.query(`insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')`, [
        id,
        lojista,
      ]),
    );
    return id;
  }

  beforeAll(async () => {
    for (const [id, nome] of [
      [lojista, 'Dono status'],
      [intruso, 'Intruso status'],
    ] as const) {
      await poolPlataforma.query(
        'insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)',
        [id, nome, `${id}@teste.local`],
      );
    }
    loja = await criarLoja('suspensa');
  });

  it('dono de loja suspensa recebe 403 "Loja suspensa." em toda rota do painel', async () => {
    for (const rota of rotasDeLoja()) {
      const requestId = novoRequestId();
      const resposta = await app.inject({
        method: rota.metodo as 'GET',
        url: preencher(rota.caminho, randomUUID()),
        headers: { ...comoLojista(lojista, loja), 'x-request-id': requestId },
      });
      const rotulo = `${rota.metodo} ${rota.caminho}`;
      expect(resposta.statusCode, rotulo).toBe(403);
      expect(resposta.json<{ message: string }>().message, rotulo).toBe('Loja suspensa.');
      expect(await negacaoDaRequisicao(requestId), rotulo).toMatchObject([
        { ator_id: lojista, dados: { motivo: 'loja_suspensa', loja_pedida: loja } },
      ]);
    }
  });

  it('quem não é da loja suspensa recebe o 403 genérico (não descobre a suspensão)', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/painel/loja',
      headers: comoLojista(intruso, loja),
    });
    expect(resposta.statusCode).toBe(403);
    expect(resposta.body).not.toContain('suspensa');
  });

  it('loja pendente continua acessível ao dono', async () => {
    const pendente = await criarLoja('pendente');
    const resposta = await app.inject({
      method: 'GET',
      url: '/painel/loja',
      headers: comoLojista(lojista, pendente),
    });
    expect(resposta.statusCode).toBe(200);
    expect(lojaPainelRespostaSchema.parse(resposta.json())).toMatchObject({
      id: pendente,
      status: 'pendente',
    });
  });
});
