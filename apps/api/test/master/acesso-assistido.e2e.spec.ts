import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  acessoAssistidoIniciadoSchema,
  acessoAssistidoRespostaSchema,
  CABECALHO_ACESSO_ASSISTIDO,
  listaAuditoriaRespostaSchema,
  PERMISSOES_ACESSO_ASSISTIDO,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { COOKIES } from '../../src/infra/auth/cookies.js';
import { CABECALHO_LOJA } from '../../src/infra/auth/guard-lojista.js';
import { SessoesService } from '../../src/infra/auth/sessoes.service.js';
import { BancoPlataforma } from '../../src/infra/plataforma/banco-plataforma.service.js';
import { criarApp, ORIGEM_MASTER, ORIGEM_PAINEL } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';

// Acesso assistido (etapa 7, fatia 5a; decisão 0011), com o autenticador real (cookies e Redis).
type Linha = Record<string, unknown>;
type Metodo = 'GET' | 'POST' | 'PATCH' | 'PUT';

interface Pessoa {
  id: string;
  cookie: string;
}

interface Loja {
  id: string;
  /** Sessão do dono. */
  cookie: string;
}

const ENCERRADO = {
  mensagem: 'O acesso de suporte terminou.',
  motivo: 'acesso_assistido_encerrado',
};

let app: NestFastifyApplication;
let plataforma: pg.Pool;
let suporte: Pessoa;
let loja: Loja;

async function consultar<T extends Linha>(sql: string, parametros: unknown[], tenant?: string) {
  const { rows } = await naLoja(plataforma, tenant ?? null, (c) => c.query<T>(sql, parametros));
  return rows;
}

async function sessao(dominio: 'equipe' | 'lojista', id: string): Promise<string> {
  return `${COOKIES[dominio]}=${await app.get(SessoesService).criar(dominio, id)}`;
}

async function criarPessoa(papel = 'suporte'): Promise<Pessoa> {
  const id = randomUUID();
  await consultar(
    `insert into usuarios_equipe (id, nome, email, papel) values ($1, 'Pessoa do Suporte', $2, $3)`,
    [id, `${id}@plataforma.exemplo`, papel],
  );
  await consultar(
    `insert into credenciais_equipe (usuario_id, hash_senha, cadastro_2fa_liberado)
     values ($1, 'sem-uso', true)`,
    [id],
  );
  return { id, cookie: await sessao('equipe', id) };
}

async function criarLoja(status = 'ativa'): Promise<Loja> {
  const id = randomUUID();
  const dono = randomUUID();
  await naLoja(plataforma, id, async (c) => {
    await c.query(
      `insert into tenants (id, nome, subdominio, documento, status, ativada_em, suspensa_em, motivo_suspensao)
       values ($1, 'Loja Assistida', $2, '52998224725', $3, now(),
               case when $3 = 'suspensa' then now() end,
               case when $3 = 'suspensa' then 'outro' end)`,
      [id, `assist-${id.slice(0, 8)}`, status],
    );
    await c.query(`insert into usuarios_lojista (id, nome, email) values ($1, 'Dona', $2)`, [
      dono,
      `${dono}@teste.local`,
    ]);
    await c.query(
      `insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')`,
      [id, dono],
    );
  });
  return { id, cookie: await sessao('lojista', dono) };
}

function iniciar(pessoa: Pessoa, lojaId: string, corpo: object = { motivo: 'chamado' }) {
  return app.inject({
    method: 'POST',
    url: `/master/lojas/${lojaId}/acesso-assistido`,
    headers: { origin: ORIGEM_MASTER, cookie: pessoa.cookie },
    payload: corpo,
  });
}

async function acessar(pessoa: Pessoa, lojaId: string): Promise<string> {
  const resposta = await iniciar(pessoa, lojaId);
  expect(resposta.statusCode, resposta.body).toBe(201);
  return acessoAssistidoIniciadoSchema.parse(resposta.json()).id;
}

function painel(
  metodo: Metodo,
  url: string,
  opcoes: { cookie: string; loja: string; acesso?: string; corpo?: object; requestId?: string },
) {
  return app.inject({
    method: metodo,
    url: `/painel${url}`,
    headers: {
      origin: ORIGEM_PAINEL,
      cookie: opcoes.cookie,
      [CABECALHO_LOJA]: opcoes.loja,
      ...(opcoes.acesso === undefined ? {} : { [CABECALHO_ACESSO_ASSISTIDO]: opcoes.acesso }),
      ...(opcoes.requestId ? { 'x-request-id': opcoes.requestId } : {}),
    },
    ...(opcoes.corpo ? { payload: opcoes.corpo } : {}),
  });
}

/** Uma leitura qualquer com o acesso. */
const ler = (pessoa: Pessoa, lojaId: string, acesso: string) =>
  painel('GET', '/loja', { cookie: pessoa.cookie, loja: lojaId, acesso });

const auditoriaDe = (pessoa: Pessoa) =>
  consultar(
    `select acao, alvo, dados from auditoria_plataforma where ator_id = $1 order by criado_em`,
    [pessoa.id],
  );

function esperarEncerrado(resposta: Awaited<ReturnType<typeof ler>>): void {
  expect(resposta.statusCode).toBe(403);
  expect(resposta.json()).toEqual(ENCERRADO);
}

beforeAll(async () => {
  app = await criarApp({ autenticadorReal: true });
  plataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
});

beforeEach(async () => {
  [suporte, loja] = await Promise.all([criarPessoa(), criarLoja()]);
});

afterAll(async () => {
  await app?.close();
  await plataforma?.end();
});

describe('acesso assistido: uso', () => {
  it('suporte inicia, lê pedidos, muda preço e estoque e encerra; depois disso, 403', async () => {
    const inicio = await iniciar(suporte, loja.id, { motivo: 'chamado', chamado: 'SUP-12' });
    expect(inicio.statusCode, inicio.body).toBe(201);
    expect(inicio.headers['cache-control']).toBe('no-store');
    const { id: acesso, expiraEm } = acessoAssistidoIniciadoSchema.parse(inicio.json());
    const minutos = (Date.parse(expiraEm) - Date.now()) / 60_000;
    expect(minutos).toBeGreaterThan(58);
    expect(minutos).toBeLessThan(61);
    const como = { cookie: suporte.cookie, loja: loja.id, acesso };

    const consulta = await painel('GET', '/acesso-assistido', como);
    const { acesso: consultado } = acessoAssistidoRespostaSchema.parse(consulta.json());
    expect(consultado?.restanteSegundos).toBeGreaterThan(3500);
    expect(consultado?.restanteSegundos).toBeLessThanOrEqual(3600);
    expect(consultado).toMatchObject({
      id: acesso,
      loja: { id: loja.id, nome: 'Loja Assistida', status: 'ativa' },
      permissoes: PERMISSOES_ACESSO_ASSISTIDO,
      expiraEm,
    });

    const pedidos = randomUUID();
    expect((await painel('GET', '/pedidos', { ...como, requestId: pedidos })).statusCode).toBe(200);

    const criado = await painel('POST', '/produtos', {
      ...como,
      corpo: { nome: 'Vestido', variacoes: [{ precoCentavos: 1000, estoqueInicial: 1 }] },
    });
    expect(criado.statusCode, criado.body).toBe(201);
    const produto = produtoPainelRespostaSchema.parse(criado.json());
    const variacaoId = produto.variacoes[0]!.id;
    const massa = await painel('PATCH', '/produtos/variacoes/massa', {
      ...como,
      corpo: { itens: [{ variacaoId, precoCentavos: 2500, disponivel: 7 }] },
    });
    expect(massa.statusCode, massa.body).toBe(200);
    expect(massa.json()).toMatchObject([{ precoCentavos: 2500, estoque: { disponivel: 7 } }]);
    const arquivado = await painel('POST', `/produtos/${produto.id}/arquivar`, como);
    expect(arquivado.statusCode, arquivado.body).toBeLessThan(300);

    expect((await painel('POST', '/acesso-assistido/encerrar', como)).statusCode).toBe(204);
    esperarEncerrado(await painel('GET', '/pedidos', como));

    // Cada requisição, inclusive as leituras, gera uma linha na plataforma.
    const requisicao = (alvo: string, dados: object = {}) => ({
      acao: 'acesso_assistido.requisicao',
      alvo,
      dados: { loja_id: loja.id, acesso_id: acesso, ...dados },
    });
    const doAcesso = (acao: string, dados: object = {}) => ({
      acao,
      alvo: `loja:${loja.id}`,
      dados: { loja_id: loja.id, acesso_id: acesso, ...dados },
    });
    expect(await auditoriaDe(suporte)).toEqual([
      doAcesso('acesso_assistido.iniciado', { motivo: 'chamado' }),
      requisicao('GET /painel/acesso-assistido'),
      requisicao('GET /painel/pedidos'),
      requisicao('POST /painel/produtos'),
      requisicao('PATCH /painel/produtos/variacoes/massa'),
      requisicao('POST /painel/produtos/:id/arquivar', { recurso: produto.id }),
      requisicao('POST /painel/acesso-assistido/encerrar'),
      doAcesso('acesso_assistido.encerrado'),
      {
        acao: 'acesso.negado',
        alvo: 'GET /painel/pedidos',
        dados: {
          loja_id: loja.id,
          acesso_id: acesso,
          motivo: 'acesso_assistido_encerrado',
        },
      },
    ]);
    expect(
      await consultar('select 1 from auditoria_plataforma where request_id = $1', [pedidos]),
    ).toHaveLength(1);
    expect(
      await consultar(
        'select motivo, chamado from acessos_assistidos where id = $1',
        [acesso],
        loja.id,
      ),
    ).toEqual([{ motivo: 'chamado', chamado: 'SUP-12' }]);

    // O dono vê o início, as alterações e o fim, sem a pessoa, o motivo nem o id do acesso.
    const historico = await painel('GET', '/auditoria?porPagina=100', {
      cookie: loja.cookie,
      loja: loja.id,
    });
    const itens = listaAuditoriaRespostaSchema
      .parse(historico.json())
      .itens.filter((i) => i.acao.startsWith('acesso_assistido.'))
      .reverse();
    expect(itens.map((i) => [i.acao, i.alvo])).toEqual([
      ['acesso_assistido.iniciado', `loja:${loja.id}`],
      ['acesso_assistido.alteracao', 'POST /painel/produtos'],
      ['acesso_assistido.alteracao', 'PATCH /painel/produtos/variacoes/massa'],
      ['acesso_assistido.alteracao', 'POST /painel/produtos/:id/arquivar'],
      ['acesso_assistido.encerrado', `loja:${loja.id}`],
    ]);
    for (const item of itens)
      expect(item).toMatchObject({ autor: 'equipe_suporte', autorId: null });
    for (const segredo of [suporte.id, acesso, 'Pessoa do Suporte', 'SUP-12', 'chamado']) {
      expect(historico.body).not.toContain(segredo);
    }
  });

  it('escrita recusada não entra no histórico da loja', async () => {
    const acesso = await acessar(suporte, loja.id);
    const como = { cookie: suporte.cookie, loja: loja.id, acesso };
    expect((await painel('POST', '/produtos', { ...como, corpo: {} })).statusCode).toBe(400);
    expect(
      await consultar(
        `select 1 from auditoria_loja where acao = 'acesso_assistido.alteracao'`,
        [],
        loja.id,
      ),
    ).toEqual([]);
  });

  it('se a auditoria da plataforma falhar, a requisição falha', async () => {
    const acesso = await acessar(suporte, loja.id);
    const espiao = vi
      .spyOn(BancoPlataforma.prototype, 'transacaoNaLoja')
      .mockRejectedValueOnce(new Error('banco fora do ar'));
    try {
      expect((await ler(suporte, loja.id, acesso)).statusCode).toBe(500);
    } finally {
      espiao.mockRestore();
    }
    expect((await ler(suporte, loja.id, acesso)).statusCode).toBe(200);
  });

  it('loja suspensa: a equipe entra, e o lojista continua barrado', async () => {
    const suspensa = await criarLoja('suspensa');
    const acesso = await acessar(suporte, suspensa.id);
    const como = { cookie: suporte.cookie, loja: suspensa.id, acesso };
    expect((await painel('GET', '/pedidos', como)).statusCode).toBe(200);
    const dono = await painel('GET', '/pedidos', { cookie: suspensa.cookie, loja: suspensa.id });
    expect(dono.statusCode).toBe(403);
    expect(dono.body).toContain('Loja suspensa.');
  });

  it('dois acessos em lojas diferentes valem juntos; repetir na mesma encerra o primeiro', async () => {
    const outra = await criarLoja();
    const [primeiro, daOutra] = [await acessar(suporte, loja.id), await acessar(suporte, outra.id)];
    expect((await ler(suporte, loja.id, primeiro)).statusCode).toBe(200);
    expect((await ler(suporte, outra.id, daOutra)).json()).toMatchObject({ id: outra.id });

    const segundo = await acessar(suporte, loja.id);
    esperarEncerrado(await ler(suporte, loja.id, primeiro));
    expect((await ler(suporte, loja.id, segundo)).statusCode).toBe(200);
    expect((await ler(suporte, outra.id, daOutra)).statusCode).toBe(200);
  });

  it('inícios simultâneos: um fica aberto, e os outros recebem 409 ou são encerrados', async () => {
    const respostas = await Promise.all([1, 2, 3].map(() => iniciar(suporte, loja.id)));
    const codigos = respostas.map((r) => r.statusCode);
    expect(codigos).toContain(201);
    expect(codigos.filter((c) => c !== 201 && c !== 409)).toEqual([]);
    expect(
      await consultar('select 1 from acessos_assistidos where encerrado_em is null', [], loja.id),
    ).toHaveLength(1);
  });

  it('o que venceu sozinho termina no prazo, sem linha de fim, e não impede outro', async () => {
    const vencido = await inserirVencido();
    esperarEncerrado(await ler(suporte, loja.id, vencido));
    await acessar(suporte, loja.id);
    expect(
      await consultar(
        'select encerrado_em = expira_em as no_prazo from acessos_assistidos where id = $1',
        [vencido],
        loja.id,
      ),
    ).toEqual([{ no_prazo: true }]);
    expect((await auditoriaDe(suporte)).map((l) => l.acao)).not.toContain(
      'acesso_assistido.encerrado',
    );
  });
});

async function inserirVencido(): Promise<string> {
  const [linha] = await consultar<{ id: string }>(
    `insert into acessos_assistidos (tenant_id, usuario_id, motivo, criado_em, expira_em)
     values ($1, $2, 'outro', now() - interval '61 minutes', now() - interval '1 minute')
     returning id`,
    [loja.id, suporte.id],
    loja.id,
  );
  return linha!.id;
}

describe('acesso assistido: quem não entra', () => {
  it('financeiro e somente leitura: 403 ao iniciar; loja inexistente, 404; entrada inválida, 400', async () => {
    for (const papel of ['financeiro', 'somente_leitura']) {
      expect((await iniciar(await criarPessoa(papel), loja.id)).statusCode).toBe(403);
    }
    expect((await iniciar(suporte, randomUUID())).statusCode).toBe(404);
    expect((await iniciar(suporte, loja.id, {})).statusCode).toBe(400);
    expect(
      (await iniciar(suporte, loja.id, { motivo: 'outro', chamado: 'texto livre' })).statusCode,
    ).toBe(400);
  });

  it('acesso de outra loja, de outra pessoa, inexistente ou malformado: 403, auditado', async () => {
    const outra = await criarLoja();
    const colega = await criarPessoa();
    const acesso = await acessar(suporte, loja.id);
    const casos: [Pessoa, string, string][] = [
      [suporte, outra.id, acesso],
      [colega, loja.id, acesso],
      [suporte, loja.id, randomUUID()],
      [suporte, loja.id, 'nao-e-uuid'],
      [suporte, loja.id, ''],
    ];
    for (const [pessoa, lojaId, id] of casos) {
      esperarEncerrado(await ler(pessoa, lojaId, id));
      expect((await auditoriaDe(pessoa)).at(-1)).toMatchObject({
        acao: 'acesso.negado',
        alvo: 'GET /painel/loja',
        dados: { motivo: 'acesso_assistido_encerrado', loja_id: lojaId },
      });
    }
  });

  it('com o cabeçalho, só vale a sessão da equipe; sem ele, só a do lojista', async () => {
    const acesso = await acessar(suporte, loja.id);
    const invalida = `${COOKIES.equipe}=${'x'.repeat(43)}`;
    const pedir = (cookie: string, comCabecalho: boolean) =>
      painel('GET', '/acesso-assistido', {
        cookie,
        loja: loja.id,
        ...(comCabecalho ? { acesso } : {}),
      });
    expect((await pedir(loja.cookie, true)).statusCode).toBe(401);
    expect((await pedir(`${invalida}; ${loja.cookie}`, true)).statusCode).toBe(401);
    expect((await pedir(suporte.cookie, false)).statusCode).toBe(401);

    const asDuas = `${suporte.cookie}; ${loja.cookie}`;
    expect((await pedir(asDuas, true)).json()).toMatchObject({ acesso: { id: acesso } });
    expect((await pedir(asDuas, false)).json()).toEqual({ acesso: null });
  });

  it('o lojista não encerra acesso nenhum (404)', async () => {
    const acesso = await acessar(suporte, loja.id);
    const como = { cookie: loja.cookie, loja: loja.id };
    expect((await painel('POST', '/acesso-assistido/encerrar', como)).statusCode).toBe(404);
    expect((await ler(suporte, loja.id, acesso)).statusCode).toBe(200);
  });

  it('sair do Master corta o acesso na hora', async () => {
    const acesso = await acessar(suporte, loja.id);
    const saida = await app.inject({
      method: 'POST',
      url: '/master/auth/sair',
      headers: { origin: ORIGEM_MASTER, cookie: suporte.cookie },
    });
    expect(saida.statusCode).toBe(204);
    expect((await ler(suporte, loja.id, acesso)).statusCode).toBe(401);
  });

  it.each([
    ['desativada', 'update usuarios_equipe set ativo = false where id = $1'],
    ['financeiro', `update usuarios_equipe set papel = 'financeiro' where id = $1`],
    [
      'bloqueada',
      'update credenciais_equipe set segundo_fator_bloqueado_em = now() where usuario_id = $1',
    ],
  ])('pessoa %s perde o acesso, mesmo com a sessão ainda no Redis', async (_, sql) => {
    const acesso = await acessar(suporte, loja.id);
    await consultar(sql, [suporte.id]);
    esperarEncerrado(await ler(suporte, loja.id, acesso));
  });

  it('as rotas pessoais do lojista recusam a equipe', async () => {
    const acesso = await acessar(suporte, loja.id);
    const como = { cookie: suporte.cookie, loja: loja.id, acesso };
    const corpo = { senhaAtual: 'desenvolvimento-local', senhaNova: 'outra-senha-bem-longa' };
    for (const resposta of [
      await painel('POST', '/auth/trocar-senha', { ...como, corpo }),
      await painel('GET', '/auth/sessao', como),
      await painel('GET', '/conta/avisos', como),
    ]) {
      expect(resposta.statusCode).toBe(403);
    }
  });
});
