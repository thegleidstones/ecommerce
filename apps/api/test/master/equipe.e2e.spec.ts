import { randomInt, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  cadastroTotpRespostaSchema,
  codigosRecuperacaoRespostaSchema,
  listaEquipeRespostaSchema,
  pessoaComLinkRespostaSchema,
  type PessoaEquipe,
  pessoaEquipeSchema,
} from '@ecommerce/contratos';
import { Redis } from 'ioredis';
import { Secret, TOTP } from 'otpauth';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MAX_ERROS_2FA_POR_DIA } from '../../src/infra/auth/limites.service.js';
import { gerarHashSenha } from '../../src/infra/auth/senhas.js';
import { criarApp, ORIGEM_MASTER } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { mudarComoDono } from '../apoio/senha.js';

// Equipe do Master (etapa 7, fatia 3a; decisão 0011), com sessões e segundo fator de verdade.
const SENHA = 'desenvolvimento-local';
const SENHA_NOVA = 'outra-senha-bem-longa';
const SESSAO = '__Host-sessao_equipe';
const PENDENTE = '__Host-pre2fa_equipe';

let app: NestFastifyApplication;
let pool: pg.Pool;
let redis: Redis;

type Resposta = Awaited<ReturnType<NestFastifyApplication['inject']>>;

interface Membro {
  id: string;
  email: string;
  senha: string;
  segredo: string;
  cookie: string;
  codigos: string[];
}

/** Administrador próprio deste arquivo: os da semente são usados por outros testes. */
let admin: Membro;

function post(url: string, payload: unknown, cookie?: string) {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as Record<string, unknown>,
    // Cada chamada vem de um IP: o teto por IP não interfere.
    remoteAddress: `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    headers: { origin: ORIGEM_MASTER, ...(cookie ? { cookie } : {}) },
  });
}

const get = (url: string, cookie: string) =>
  app.inject({ method: 'GET', url, headers: { cookie } });

function cookieDe(resposta: Resposta, nome: string): string {
  const cookie = resposta.cookies.find((c) => c.name === nome);
  if (!cookie?.value) throw new Error(`sem cookie ${nome} (${resposta.statusCode})`);
  return `${nome}=${cookie.value}`;
}

const codigoAgora = (segredo: string) =>
  new TOTP({ secret: Secret.fromBase32(segredo), digits: 6, period: 30 }).generate();

/** Um código que o aplicativo não daria agora, nem nos períodos vizinhos. */
function codigoErrado(segredo: string): string {
  const totp = new TOTP({ secret: Secret.fromBase32(segredo), digits: 6, period: 30 });
  let codigo: string;
  do codigo = String(randomInt(1_000_000)).padStart(6, '0');
  while (totp.validate({ token: codigo, window: 2 }) !== null);
  return codigo;
}

const consultar = <T extends pg.QueryResultRow>(sql: string, parametros: unknown[] = []) =>
  naLoja(pool, null, async (c) => (await c.query<T>(sql, parametros)).rows);

/**
 * Código válido agora. Volta o último passo usado e o teto de 15 min: os testes fazem em segundos o
 * que uma pessoa faria em vários períodos de 30 s.
 */
async function codigoNovo({ id, segredo }: Pick<Membro, 'id' | 'segredo'>): Promise<string> {
  await consultar('update credenciais_equipe set totp_ultimo_passo = null where usuario_id = $1', [
    id,
  ]);
  await redis.del(`limite:2fa:${id}`);
  return codigoAgora(segredo);
}

const emailNovo = () => `eq-${randomUUID().slice(0, 8)}@plataforma.exemplo`;

async function entrarComSenha(email: string, senha: string): Promise<Resposta> {
  return post('/master/auth/entrar', { email, senha });
}

async function cadastrarAplicativo(email: string, senha: string) {
  const entrada = await entrarComSenha(email, senha);
  expect(entrada.json()).toEqual({ etapa: 'cadastrar_segundo_fator' });
  const pendente = cookieDe(entrada, PENDENTE);
  const { segredo } = cadastroTotpRespostaSchema.parse(
    (await post('/master/auth/segundo-fator/cadastro', {}, pendente)).json(),
  );
  const fim = await post(
    '/master/auth/segundo-fator/confirmar',
    { codigo: codigoAgora(segredo) },
    pendente,
  );
  expect(fim.statusCode).toBe(200);
  const { codigos } = codigosRecuperacaoRespostaSchema.parse(fim.json());
  return { segredo, codigos, cookie: cookieDe(fim, SESSAO) };
}

/** Pessoa com senha e segundo fator prontos, gravada direto no banco. */
async function membro(papel: string): Promise<Membro> {
  const id = randomUUID();
  const email = emailNovo();
  await consultar(
    `insert into usuarios_equipe (id, nome, email, papel) values ($1, 'Pessoa Teste', $2, $3)`,
    [id, email, papel],
  );
  await consultar(
    'insert into credenciais_equipe (usuario_id, hash_senha, cadastro_2fa_liberado) values ($1, $2, true)',
    [id, await gerarHashSenha(SENHA)],
  );
  return { id, email, senha: SENHA, ...(await cadastrarAplicativo(email, SENHA)) };
}

/** Ação do administrador sobre alguém, com um código válido. */
async function agir(acao: string, dados: object = {}, quem = admin): Promise<Resposta> {
  return post(`/master/equipe${acao}`, { ...dados, codigo: await codigoNovo(quem) }, quem.cookie);
}

async function criarPessoa(papel = 'suporte') {
  const email = emailNovo();
  const resposta = await agir('', { nome: 'Pessoa Nova', email, papel });
  expect(resposta.statusCode).toBe(201);
  expect(resposta.headers['cache-control']).toBe('no-store');
  return { email, ...pessoaComLinkRespostaSchema.parse(resposta.json()) };
}

async function gerarLink(id: string, refazerSegundoFator = false): Promise<string> {
  const resposta = await agir(`/${id}/link`, { refazerSegundoFator });
  expect(resposta.statusCode).toBe(201);
  return pessoaComLinkRespostaSchema.parse(resposta.json()).link.token;
}

const definirSenha = (token: string, senha = SENHA_NOVA) =>
  post('/master/auth/definir-senha', { token, senha });

async function pessoaNaLista(id: string): Promise<PessoaEquipe> {
  const lista = listaEquipeRespostaSchema.parse((await get('/master/equipe', admin.cookie)).json());
  return lista.itens.find((p) => p.id === id)!;
}

const acoesSobre = async (id: string) =>
  (
    await consultar<{ acao: string }>(
      'select acao from auditoria_plataforma where alvo = $1 order by criado_em',
      [`equipe:${id}`],
    )
  ).map((r) => r.acao);

beforeAll(async () => {
  redis = new Redis(process.env.REDIS_URL!);
  app = await criarApp({ autenticadorReal: true });
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
  admin = await membro('administrador');
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  redis?.disconnect();
});

describe('link de acesso', () => {
  it('criar, usar o link, cadastrar o aplicativo e entrar', async () => {
    const { pessoa, link, email } = await criarPessoa();
    expect(pessoa).toMatchObject({ email, ativo: true, acesso: 'aguardando_senha' });
    expect(pessoa.linkAbertoAte).toBe(link.expiraEm);
    expect((await entrarComSenha(email, SENHA_NOVA)).statusCode).toBe(401);

    expect((await definirSenha(link.token)).statusCode).toBe(204);
    expect(await pessoaNaLista(pessoa.id)).toMatchObject({
      acesso: 'aguardando_segundo_fator',
      linkAbertoAte: null,
    });
    const { cookie } = await cadastrarAplicativo(email, SENHA_NOVA);
    expect((await get('/master/lojas', cookie)).statusCode).toBe(200);
    expect((await pessoaNaLista(pessoa.id)).acesso).toBe('completo');
  });

  it('usado, vencido, revogado, de pessoa inativa ou inexistente: mesma resposta', async () => {
    const usado = await criarPessoa();
    await definirSenha(usado.link.token);
    const vencido = await criarPessoa();
    await mudarComoDono(
      'links_acesso_equipe',
      `update links_acesso_equipe set expira_em = now() - interval '1 second' where usuario_id = $1`,
      [vencido.pessoa.id],
    );
    const revogado = await criarPessoa();
    await gerarLink(revogado.pessoa.id);
    const inativa = await criarPessoa();
    await consultar('update usuarios_equipe set ativo = false where id = $1', [inativa.pessoa.id]);

    const tokens = [usado, vencido, revogado, inativa].map((p) => p.link.token);
    for (const token of [...tokens, 'a'.repeat(43)]) {
      const resposta = await definirSenha(token, 'mais-uma-senha-longa');
      expect(resposta.statusCode).toBe(400);
      expect(resposta.json()).toMatchObject({ message: 'Link inválido ou vencido.' });
    }
  });

  it('dois usos simultâneos: só um vale', async () => {
    const { link } = await criarPessoa();
    const respostas = await Promise.all([definirSenha(link.token), definirSenha(link.token)]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([204, 400]);
  });

  it('só de senha: o segundo fator continua o mesmo, e as sessões caem', async () => {
    const pessoa = await membro('suporte');
    const token = await gerarLink(pessoa.id);
    expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(200);
    expect((await definirSenha(token)).statusCode).toBe(204);
    expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(401);

    const entrada = await entrarComSenha(pessoa.email, SENHA_NOVA);
    expect(entrada.json()).toEqual({ etapa: 'segundo_fator' });
    const fim = await post(
      '/master/auth/segundo-fator',
      { codigo: await codigoNovo(pessoa) },
      cookieDe(entrada, PENDENTE),
    );
    expect(fim.statusCode).toBe(200);
  });

  it('refazer o segundo fator: senha, aplicativo, códigos e sessões antigos não servem', async () => {
    const pessoa = await membro('suporte');
    const pendente = cookieDe(await entrarComSenha(pessoa.email, SENHA), PENDENTE);
    const token = await gerarLink(pessoa.id.toUpperCase(), true);

    expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(401);
    for (const codigo of [codigoAgora(pessoa.segredo), pessoa.codigos[0]]) {
      expect((await post('/master/auth/segundo-fator', { codigo }, pendente)).statusCode).toBe(401);
    }
    const comSenhaAntiga = await entrarComSenha(pessoa.email, SENHA);
    expect(comSenhaAntiga.statusCode).toBe(403);
    expect(comSenhaAntiga.cookies.find((c) => c.name === PENDENTE)).toBeUndefined();
    expect((await pessoaNaLista(pessoa.id)).acesso).toBe('aguardando_senha');
    expect(
      await consultar('select 1 from codigos_recuperacao_equipe where usuario_id = $1', [
        pessoa.id,
      ]),
    ).toEqual([]);

    expect((await definirSenha(token)).statusCode).toBe(204);
    const { segredo } = await cadastrarAplicativo(pessoa.email, SENHA_NOVA);
    expect(segredo).not.toBe(pessoa.segredo);
  });
});

describe('quem pode', () => {
  it.each(['suporte', 'financeiro', 'somente_leitura'])('%s não vê nem altera', async (papel) => {
    const pessoa = await membro(papel);
    const alvo = randomUUID();
    expect((await get('/master/equipe', pessoa.cookie)).statusCode).toBe(403);
    for (const rota of ['', `/${alvo}/papel`, `/${alvo}/desativar`, `/${alvo}/reativar`]) {
      expect((await agir(rota, {}, pessoa)).statusCode).toBe(403);
    }
    expect((await agir(`/${alvo}/link`, {}, pessoa)).statusCode).toBe(403);
  });

  it('ninguém altera a si mesmo', async () => {
    for (const [rota, dados] of [
      ['papel', { papel: 'suporte' }],
      ['desativar', {}],
      ['reativar', {}],
      ['link', {}],
    ] as const) {
      // Em maiúsculas é o mesmo id para o banco.
      for (const id of [admin.id, admin.id.toUpperCase()]) {
        expect((await agir(`/${id}/${rota}`, dados)).statusCode).toBe(409);
      }
    }
    expect(await pessoaNaLista(admin.id)).toMatchObject({ papel: 'administrador', ativo: true });
  });

  it('dois administradores se desativando ao mesmo tempo: um continua', async () => {
    const [a, b] = [await membro('administrador'), await membro('administrador')];
    const respostas = await Promise.all([
      agir(`/${b.id}/desativar`, {}, a),
      agir(`/${a.id}/desativar`, {}, b),
    ]);
    // A que perde já não é administradora quando a trava chega (403) ou já perdeu a sessão (401).
    expect(respostas.filter((r) => r.statusCode === 200)).toHaveLength(1);
    const ativos = await consultar('select id from usuarios_equipe where ativo and id = any($1)', [
      [a.id, b.id],
    ]);
    expect(ativos).toHaveLength(1);
  });
});

describe('ações sobre a pessoa', () => {
  it('papel, desativar e reativar; repetir não muda nada nem audita de novo', async () => {
    const pessoa = await membro('suporte');
    for (let i = 0; i < 2; i++) {
      const mudada = await agir(`/${pessoa.id}/papel`, { papel: 'financeiro' });
      expect(pessoaEquipeSchema.parse(mudada.json()).papel).toBe('financeiro');
    }
    const token = await gerarLink(pessoa.id);
    for (let i = 0; i < 2; i++) {
      const desativada = await agir(`/${pessoa.id}/desativar`);
      expect(pessoaEquipeSchema.parse(desativada.json())).toMatchObject({
        ativo: false,
        linkAbertoAte: null,
      });
    }
    expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(401);
    expect((await agir(`/${pessoa.id}/link`)).statusCode).toBe(409);
    for (let i = 0; i < 2; i++) {
      const reativada = await agir(`/${pessoa.id}/reativar`);
      expect(pessoaEquipeSchema.parse(reativada.json()).ativo).toBe(true);
    }
    // Reativar não devolve a sessão nem o link de antes.
    expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(401);
    expect((await definirSenha(token)).statusCode).toBe(400);
    expect(await acoesSobre(pessoa.id)).toEqual([
      'equipe.papel_alterado',
      'equipe.link_gerado',
      'equipe.desativada',
      'equipe.reativada',
    ]);
  });

  it('e-mail repetido é 409; pessoa inexistente é 404', async () => {
    const dados = { nome: 'Repetida', email: admin.email, papel: 'suporte' };
    expect((await agir('', dados)).statusCode).toBe(409);
    expect((await agir(`/${randomUUID()}/desativar`)).statusCode).toBe(404);
  });

  it('código ausente, errado, repetido ou de recuperação: 400 no campo, e nada muda', async () => {
    const pessoa = await membro('suporte');
    const rota = `/master/equipe/${pessoa.id}/desativar`;
    const usado = await codigoNovo(admin);
    const papel = { papel: 'suporte', codigo: usado };
    expect((await post(`/master/equipe/${pessoa.id}/papel`, papel, admin.cookie)).statusCode).toBe(
      200,
    );
    for (const codigo of [undefined, codigoErrado(admin.segredo), usado, admin.codigos[0]]) {
      const resposta = await post(rota, { codigo }, admin.cookie);
      expect(resposta.statusCode).toBe(400);
      expect(resposta.json()).toMatchObject({ problemas: [{ campo: 'codigo' }] });
    }
    expect((await pessoaNaLista(pessoa.id)).ativo).toBe(true);
    expect(await acoesSobre(pessoa.id)).toEqual([]);
  });
});

describe('bloqueio por códigos errados no dia', () => {
  const chave = (id: string) => `limite:2fa-erros-dia:${id}`;
  const quaseNoTeto = (id: string) => redis.set(chave(id), MAX_ERROS_2FA_POR_DIA - 2, 'EX', 3600);

  it('no login: o 30º erro bloqueia, o código certo não entra e só o link desbloqueia', async () => {
    const pessoa = await membro('suporte');
    await quaseNoTeto(pessoa.id);
    const pendente = cookieDe(await entrarComSenha(pessoa.email, SENHA), PENDENTE);
    const errar = async () =>
      post('/master/auth/segundo-fator', { codigo: codigoErrado(pessoa.segredo) }, pendente);

    expect((await errar()).statusCode).toBe(401);
    expect((await pessoaNaLista(pessoa.id)).acesso).toBe('completo');
    expect((await errar()).statusCode).toBe(401);
    expect((await pessoaNaLista(pessoa.id)).acesso).toBe('bloqueado');

    const certo = await codigoNovo(pessoa);
    expect((await post('/master/auth/segundo-fator', { codigo: certo }, pendente)).statusCode).toBe(
      401,
    );
    expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(401);
    // 403 só depois da senha certa.
    expect((await entrarComSenha(pessoa.email, SENHA)).statusCode).toBe(403);
    expect((await entrarComSenha(pessoa.email, 'senha-errada-qualquer')).statusCode).toBe(401);

    expect((await definirSenha(await gerarLink(pessoa.id))).statusCode).toBe(204);
    expect(await redis.exists(chave(pessoa.id))).toBe(0);
    const entrada = await entrarComSenha(pessoa.email, SENHA_NOVA);
    expect(entrada.json()).toEqual({ etapa: 'segundo_fator' });
  });

  it('entrar não zera a contagem, que vence em até 24 h', async () => {
    const pessoa = await membro('suporte');
    const pendente = cookieDe(await entrarComSenha(pessoa.email, SENHA), PENDENTE);
    await post('/master/auth/segundo-fator', { codigo: codigoErrado(pessoa.segredo) }, pendente);
    const codigo = await codigoNovo(pessoa);
    expect((await post('/master/auth/segundo-fator', { codigo }, pendente)).statusCode).toBe(200);
    expect(await redis.get(chave(pessoa.id))).toBe('1');
    const prazo = await redis.ttl(chave(pessoa.id));
    expect(prazo).toBeGreaterThan(23 * 3600);
    expect(prazo).toBeLessThanOrEqual(24 * 3600);
  });

  it('na confirmação de uma ação: bloqueia e derruba a sessão', async () => {
    const outro = await membro('administrador');
    await redis.set(chave(outro.id), MAX_ERROS_2FA_POR_DIA - 1, 'EX', 3600);
    const alvo = await membro('suporte');
    const resposta = await post(
      `/master/equipe/${alvo.id}/desativar`,
      { codigo: codigoErrado(outro.segredo) },
      outro.cookie,
    );
    expect(resposta.statusCode).toBe(400);
    expect((await get('/master/equipe', outro.cookie)).statusCode).toBe(401);
    expect(
      await consultar(
        `select 1 from auditoria_plataforma where ator_id = $1 and acao = 'auth.2fa_bloqueado'`,
        [outro.id],
      ),
    ).toHaveLength(1);
  });
});

describe('sessão pendente do segundo fator', () => {
  it('trocar a senha ou desativar entre a senha e o código impede a entrada', async () => {
    const trocou = await membro('suporte');
    const desativada = await membro('suporte');
    const pendentes = new Map<Membro, string>();
    for (const pessoa of [trocou, desativada]) {
      pendentes.set(pessoa, cookieDe(await entrarComSenha(pessoa.email, SENHA), PENDENTE));
    }
    const troca = { senhaAtual: SENHA, senhaNova: SENHA_NOVA };
    expect((await post('/master/auth/trocar-senha', troca, trocou.cookie)).statusCode).toBe(204);
    expect((await agir(`/${desativada.id}/desativar`)).statusCode).toBe(200);
    expect((await agir(`/${desativada.id}/reativar`)).statusCode).toBe(200);

    for (const [pessoa, pendente] of pendentes) {
      const codigo = await codigoNovo(pessoa);
      const resposta = await post('/master/auth/segundo-fator', { codigo }, pendente);
      expect(resposta.statusCode).toBe(401);
      expect(resposta.cookies.find((c) => c.name === SESSAO)).toBeUndefined();
    }
  });
});

describe('sessão que ficou no Redis', () => {
  it('não vale com a conta bloqueada nem com o segundo fator refeito', async () => {
    // Como no comando do primeiro administrador, que muda o banco sem acessar o Redis.
    for (const mudanca of [
      'segundo_fator_bloqueado_em = now()',
      'totp_cifrado = null, totp_ativado_em = null, cadastro_2fa_liberado = false',
    ]) {
      const pessoa = await membro('suporte');
      expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(200);
      await consultar(`update credenciais_equipe set ${mudanca} where usuario_id = $1`, [
        pessoa.id,
      ]);
      expect((await get('/master/lojas', pessoa.cookie)).statusCode).toBe(403);
    }
  });
});

describe('minha conta', () => {
  it('trocar a senha renova esta sessão, derruba as outras e revoga o link aberto', async () => {
    const pessoa = await membro('suporte');
    const token = await gerarLink(pessoa.id);
    const troca = { senhaAtual: SENHA, senhaNova: SENHA_NOVA };
    const resposta = await post('/master/auth/trocar-senha', troca, pessoa.cookie);
    expect(resposta.statusCode).toBe(204);
    expect((await get('/master/auth/sessao', cookieDe(resposta, SESSAO))).statusCode).toBe(200);
    expect((await get('/master/auth/sessao', pessoa.cookie)).statusCode).toBe(401);
    expect((await definirSenha(token)).statusCode).toBe(400);
    expect((await entrarComSenha(pessoa.email, SENHA)).statusCode).toBe(401);
    expect((await entrarComSenha(pessoa.email, SENHA_NOVA)).statusCode).toBe(200);
  });

  it('senha atual errada é 400 no campo e entra no atraso do login; sem sessão é 401', async () => {
    const pessoa = await membro('suporte');
    const troca = { senhaAtual: 'senha-errada-qualquer', senhaNova: SENHA_NOVA };
    expect((await post('/master/auth/trocar-senha', troca)).statusCode).toBe(401);
    for (let i = 0; i < 5; i++) {
      const resposta = await post('/master/auth/trocar-senha', troca, pessoa.cookie);
      expect(resposta.statusCode).toBe(400);
      expect(resposta.json()).toMatchObject({ problemas: [{ campo: 'senhaAtual' }] });
    }
    expect((await post('/master/auth/trocar-senha', troca, pessoa.cookie)).statusCode).toBe(429);
  });

  it('códigos novos pedem o aplicativo e invalidam os antigos', async () => {
    const pessoa = await membro('suporte');
    const rota = '/master/auth/codigos-recuperacao';
    const errado = await post(rota, { codigo: codigoErrado(pessoa.segredo) }, pessoa.cookie);
    expect(errado.statusCode).toBe(400);
    const resposta = await post(rota, { codigo: await codigoNovo(pessoa) }, pessoa.cookie);
    expect(resposta.statusCode).toBe(200);
    const { codigos } = codigosRecuperacaoRespostaSchema.parse(resposta.json());

    const pendente = cookieDe(await entrarComSenha(pessoa.email, SENHA), PENDENTE);
    const tentar = (codigo: string) => post('/master/auth/segundo-fator', { codigo }, pendente);
    expect((await tentar(pessoa.codigos[0]!)).statusCode).toBe(401);
    expect((await tentar(codigos[0]!)).statusCode).toBe(200);
  });
});

it('a auditoria e o banco não guardam e-mail, token, senha nem código', async () => {
  const { pessoa, link, email } = await criarPessoa();
  const codigo = await codigoNovo(admin);
  await post(`/master/equipe/${pessoa.id}/papel`, { papel: 'financeiro', codigo }, admin.cookie);
  await definirSenha(link.token);
  const registros = await consultar<{ acao: string; alvo: string; dados: object }>(
    'select acao, alvo, dados from auditoria_plataforma where ator_id = any($1)',
    [[admin.id, pessoa.id]],
  );
  expect(registros.map((r) => r.acao)).toEqual(
    expect.arrayContaining(['equipe.criada', 'equipe.papel_alterado', 'equipe.link_usado']),
  );
  const texto = JSON.stringify([registros, await consultar('select * from links_acesso_equipe')]);
  for (const segredo of [email, admin.email, link.token, SENHA, SENHA_NOVA, `"${codigo}"`]) {
    expect(texto).not.toContain(segredo);
  }
});
