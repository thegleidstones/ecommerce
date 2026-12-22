import { randomInt, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  cadastroTotpRespostaSchema,
  codigosRecuperacaoRespostaSchema,
  conviteRespostaSchema,
  lojaCadastradaRespostaSchema,
  sessaoEquipeRespostaSchema,
  sessaoLojistaRespostaSchema,
} from '@ecommerce/contratos';
import { Redis } from 'ioredis';
import { Secret, TOTP } from 'otpauth';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { SessoesService } from '../../src/infra/auth/sessoes.service.js';
import { gerarHashSenha } from '../../src/infra/auth/senhas.js';
import { tokenDaRedefinicao, tokenDoConvite } from '../../src/infra/auth/token-link.js';
import { CredenciaisLojista } from '../../src/infra/banco/credenciais-lojista.service.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { criarApp, ORIGEM_MASTER, ORIGEM_PAINEL } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { eventosDeSenha, mudarComoDono } from '../apoio/senha.js';

// Login real (cookies e Redis): lojista, equipe com segundo fator e convite do dono (decisão 0003).
const SENHA = SEMENTE.senha;
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;
const { donoAurora, donoBrisa, operadorBrisa } = SEMENTE.lojistas;
const { administrador, suporte, financeiro, somenteLeitura, administradorInativo } = SEMENTE.equipe;

let app: NestFastifyApplication;
let poolPlataforma: pg.Pool;
let redis: Redis;
/** Segredo TOTP e cookie de sessão do administrador, cadastrados no beforeAll. */
let segredoAdmin: string;
let cookieAdmin: string;
let codigosAdmin: string[];

type Resposta = Awaited<ReturnType<NestFastifyApplication['inject']>>;

/** Cada chamada vem de um IP diferente: o teto por IP não interfere entre os testes. */
function ip(): string {
  return `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
}

function cookieDe(resposta: Resposta, nome: string): string {
  const cookie = resposta.cookies.find((c) => c.name === nome);
  if (!cookie?.value) throw new Error(`sem cookie ${nome}`);
  return `${nome}=${cookie.value}`;
}

function post(url: string, payload: unknown, cookie?: string, origem = ORIGEM_MASTER) {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as Record<string, unknown>,
    remoteAddress: ip(),
    headers: { origin: origem, ...(cookie ? { cookie } : {}) },
  });
}

function get(url: string, cookie: string, extras: Record<string, string> = {}) {
  return app.inject({ method: 'GET', url, remoteAddress: ip(), headers: { cookie, ...extras } });
}

function codigo(segredo: string, deslocamentoSegundos = 0): string {
  return new TOTP({ secret: Secret.fromBase32(segredo), digits: 6, period: 30 }).generate({
    timestamp: Date.now() + deslocamentoSegundos * 1000,
  });
}

async function entrarLojista(email: string, senha: string = SENHA): Promise<string> {
  const resposta = await post('/painel/auth/entrar', { email, senha }, undefined, ORIGEM_PAINEL);
  expect(resposta.statusCode).toBe(200);
  return cookieDe(resposta, '__Host-sessao_lojista');
}

/** Primeiro login da equipe: senha, cadastro do TOTP e confirmação. */
async function cadastrarEquipe(
  email: string,
): Promise<{ segredo: string; cookie: string; codigos: string[] }> {
  const entrada = await post('/master/auth/entrar', { email, senha: SENHA });
  expect(entrada.json()).toEqual({ etapa: 'cadastrar_segundo_fator' });
  const pendente = cookieDe(entrada, '__Host-pre2fa_equipe');
  const cadastro = cadastroTotpRespostaSchema.parse(
    (await post('/master/auth/segundo-fator/cadastro', {}, pendente)).json(),
  );
  const confirmacao = await post(
    '/master/auth/segundo-fator/confirmar',
    { codigo: codigo(cadastro.segredo) },
    pendente,
  );
  expect(confirmacao.statusCode).toBe(200);
  return {
    segredo: cadastro.segredo,
    cookie: cookieDe(confirmacao, '__Host-sessao_equipe'),
    codigos: codigosRecuperacaoRespostaSchema.parse(confirmacao.json()).codigos,
  };
}

async function cadastrarLoja(emailDono: string) {
  const subdominio = `auth-${randomUUID().slice(0, 8)}`;
  const resposta = await post(
    '/master/lojas',
    {
      nome: 'Loja do Convite',
      subdominio,
      documento: '52998224725',
      dono: { nome: 'Dona Nova', email: emailDono },
    },
    cookieAdmin,
  );
  expect(resposta.statusCode).toBe(201);
  return lojaCadastradaRespostaSchema.parse(resposta.json());
}

/** O link só sai por e-mail (test/emails/convite): aqui, o token do convite aberto vem do id. */
async function tokenDoConviteAberto(loja: string): Promise<string> {
  const { rows } = await naLoja(poolPlataforma, loja, (c) =>
    c.query<{ id: string }>(
      'select id from convites_lojista where usado_em is null and revogado_em is null',
    ),
  );
  expect(rows).toHaveLength(1);
  return tokenDoConvite(process.env.CHAVE_SEGREDOS!, rows[0]!.id);
}

beforeAll(async () => {
  // Limites ficam no Redis por 15 min: começa sem os de execuções anteriores.
  redis = new Redis(process.env.REDIS_URL!);
  const chaves = await redis.keys('limite:*');
  if (chaves.length > 0) await redis.del(...chaves);

  app = await criarApp({ autenticadorReal: true });
  poolPlataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
  ({
    segredo: segredoAdmin,
    cookie: cookieAdmin,
    codigos: codigosAdmin,
  } = await cadastrarEquipe(administrador.email));
});

afterAll(async () => {
  await app?.close();
  await poolPlataforma?.end();
  redis?.disconnect();
});

describe('login do lojista', () => {
  it('cria a sessão num cookie __Host- HttpOnly, Secure e SameSite=Strict', async () => {
    const resposta = await post(
      '/painel/auth/entrar',
      { email: donoAurora.email, senha: SENHA },
      undefined,
      ORIGEM_PAINEL,
    );
    expect(resposta.statusCode).toBe(200);
    expect(resposta.json()).toEqual({ etapa: 'concluido' });
    const cookie = resposta.cookies.find((c) => c.name === '__Host-sessao_lojista');
    expect(cookie).toMatchObject({ path: '/', httpOnly: true, secure: true, sameSite: 'Strict' });
    expect(cookie).not.toHaveProperty('domain');
    expect(resposta.body).not.toContain(cookie!.value);
  });

  it('a sessão lista as lojas do usuário e abre só a loja dele', async () => {
    const cookie = await entrarLojista(donoAurora.email);
    const sessao = sessaoLojistaRespostaSchema.parse(
      (await get('/painel/auth/sessao', cookie)).json(),
    );
    expect(sessao.usuario.id).toBe(donoAurora.id);
    expect(sessao.lojas.map((l) => l.id)).toContain(A);
    expect(sessao.lojas.map((l) => l.id)).not.toContain(B);

    expect((await get('/painel/loja', cookie, { 'x-loja': A })).statusCode).toBe(200);
    expect((await get('/painel/loja', cookie, { 'x-loja': B })).statusCode).toBe(403);
  });

  it('senha errada e e-mail inexistente têm a mesma resposta', async () => {
    const errada = await post(
      '/painel/auth/entrar',
      { email: donoBrisa.email, senha: 'senha-errada-qualquer' },
      undefined,
      ORIGEM_PAINEL,
    );
    const inexistente = await post(
      '/painel/auth/entrar',
      { email: 'ninguem@nada.exemplo', senha: 'senha-errada-qualquer' },
      undefined,
      ORIGEM_PAINEL,
    );
    expect(errada.statusCode).toBe(401);
    expect(inexistente.statusCode).toBe(401);
    expect(errada.json()).toEqual(inexistente.json());
  });

  it('cookie do lojista não abre o Master; cookie da equipe não abre o painel', async () => {
    const lojista = await entrarLojista(donoAurora.email);
    expect((await get('/master/lojas', lojista)).statusCode).toBe(401);
    // O mesmo token com o nome do cookie da equipe também não vale (sessão de outro domínio).
    const trocado = lojista.replace('__Host-sessao_lojista', '__Host-sessao_equipe');
    expect((await get('/master/lojas', trocado)).statusCode).toBe(401);
    expect((await get('/painel/auth/sessao', cookieAdmin)).statusCode).toBe(401);
  });

  it('cookie sem o prefixo __Host- não é aceito', async () => {
    const cookie = await entrarLojista(donoAurora.email);
    expect((await get('/painel/auth/sessao', cookie.replace('__Host-', ''))).statusCode).toBe(401);
  });

  it('sair revoga a sessão', async () => {
    const cookie = await entrarLojista(donoAurora.email);
    expect((await post('/painel/auth/sair', {}, cookie, ORIGEM_PAINEL)).statusCode).toBe(204);
    expect((await get('/painel/auth/sessao', cookie)).statusCode).toBe(401);
  });

  it('escrita sem Origin, ou vinda de uma vitrine, é recusada', async () => {
    const semOrigem = await app.inject({
      method: 'POST',
      url: '/painel/auth/entrar',
      payload: { email: donoAurora.email, senha: SENHA },
      remoteAddress: ip(),
    });
    expect(semOrigem.statusCode).toBe(403);
    const daVitrine = await post(
      '/painel/auth/entrar',
      { email: donoAurora.email, senha: SENHA },
      undefined,
      'http://aurora.teste',
    );
    expect(daVitrine.statusCode).toBe(403);
  });

  it('depois de 5 falhas, a conta entra em atraso (429), mesmo com a senha certa', async () => {
    for (let i = 0; i < 5; i++) {
      const falha = await post(
        '/painel/auth/entrar',
        { email: operadorBrisa.email, senha: 'senha-errada-qualquer' },
        undefined,
        ORIGEM_PAINEL,
      );
      expect(falha.statusCode).toBe(401);
    }
    const certa = await post(
      '/painel/auth/entrar',
      { email: operadorBrisa.email, senha: SENHA },
      undefined,
      ORIGEM_PAINEL,
    );
    expect(certa.statusCode).toBe(429);
  });
});

describe('convite do dono', () => {
  it('dono novo recebe convite de uso único e entra com a senha definida', async () => {
    const email = `dona-${randomUUID().slice(0, 8)}@convite.exemplo`;
    const loja = await cadastrarLoja(email);
    expect(loja.convite).toEqual({ expiraEm: expect.any(String) as string });
    const token = await tokenDoConviteAberto(loja.id);

    const senha = 'blusa-de-linho-azul';
    const definir = () =>
      post('/painel/auth/definir-senha', { convite: token, senha }, undefined, ORIGEM_PAINEL);
    expect((await definir()).statusCode).toBe(204);
    expect((await definir()).statusCode).toBe(400);

    const cookie = await entrarLojista(email, senha);
    const sessao = sessaoLojistaRespostaSchema.parse(
      (await get('/painel/auth/sessao', cookie)).json(),
    );
    expect(sessao.lojas).toEqual([expect.objectContaining({ id: loja.id, papel: 'dono' })]);

    // O token nunca vai para o banco nem para a auditoria.
    const { rows } = await naLoja(poolPlataforma, loja.id, (c) =>
      c.query('select token_hash, dados from convites_lojista, auditoria_loja'),
    );
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('dono que já tem login só ganha o vínculo, sem convite (a senha nunca é trocada)', async () => {
    const loja = await cadastrarLoja(donoBrisa.email);
    expect(loja.convite).toBeNull();
    const cookie = await entrarLojista(donoBrisa.email);
    const sessao = sessaoLojistaRespostaSchema.parse(
      (await get('/painel/auth/sessao', cookie)).json(),
    );
    expect(sessao.lojas.map((l) => l.id)).toEqual(expect.arrayContaining([B, loja.id]));
  });

  it('e-mail com convite pendente em outra loja não é vinculado a uma nova loja (409)', async () => {
    const email = `dona-${randomUUID().slice(0, 8)}@convite.exemplo`;
    await cadastrarLoja(email);
    const resposta = await post(
      '/master/lojas',
      {
        nome: 'Segunda Loja',
        subdominio: `auth-${randomUUID().slice(0, 8)}`,
        documento: '52998224725',
        dono: { nome: 'Dona Nova', email },
      },
      cookieAdmin,
    );
    expect(resposta.statusCode).toBe(409);
  });

  it('novo convite invalida o anterior; depois da senha definida, responde 409', async () => {
    const email = `dona-${randomUUID().slice(0, 8)}@convite.exemplo`;
    const loja = await cadastrarLoja(email);
    const antigo = await tokenDoConviteAberto(loja.id);
    const novo = await post(`/master/lojas/${loja.id}/convite`, {}, cookieAdmin);
    expect(novo.statusCode).toBe(201);
    // Nem o token nem o endereço: a equipe não vê o link.
    expect(Object.keys(conviteRespostaSchema.strict().parse(novo.json()))).toEqual(['expiraEm']);
    const token = await tokenDoConviteAberto(loja.id);

    const senha = 'saia-midi-estampada';
    const definir = (convite: string) =>
      post('/painel/auth/definir-senha', { convite, senha }, undefined, ORIGEM_PAINEL);
    expect((await definir(antigo)).statusCode).toBe(400);
    expect((await definir(token)).statusCode).toBe(204);
    expect((await post(`/master/lojas/${loja.id}/convite`, {}, cookieAdmin)).statusCode).toBe(409);
  });

  it('suporte não gera convite (403)', async () => {
    const { cookie } = await cadastrarEquipe(suporte.email);
    expect((await post(`/master/lojas/${A}/convite`, {}, cookie)).statusCode).toBe(403);
  });
});

describe('redefinir e trocar a senha', () => {
  const PRIMEIRA = 'blusa-de-linho-azul';
  const NOVA = 'saia-midi-estampada';

  /** Loja nova com o dono já com senha. */
  async function donoComSenha() {
    const email = `dona-${randomUUID().slice(0, 8)}@redefinir.exemplo`;
    const { id } = await cadastrarLoja(email);
    const convite = await tokenDoConviteAberto(id);
    const definir = { convite, senha: PRIMEIRA };
    const { statusCode } = await post(
      '/painel/auth/definir-senha',
      definir,
      undefined,
      ORIGEM_PAINEL,
    );
    expect(statusCode).toBe(204);
    return { loja: id, email };
  }

  const pedir = (email: string) =>
    post('/painel/auth/esqueci-senha', { email }, undefined, ORIGEM_PAINEL);
  const redefinir = (token: string, senha = NOVA) =>
    post('/painel/auth/redefinir-senha', { token, senha }, undefined, ORIGEM_PAINEL);
  const entrar = (email: string, senha: string) =>
    post('/painel/auth/entrar', { email, senha }, undefined, ORIGEM_PAINEL);

  /** O link só sai por e-mail (test/emails/senha): aqui, os tokens vêm dos ids dos eventos. */
  async function tokens(loja: string): Promise<string[]> {
    const eventos = await eventosDeSenha(poolPlataforma, loja, 'senha.redefinicao_solicitada');
    return eventos.map((e) => tokenDaRedefinicao(process.env.CHAVE_SEGREDOS!, e.agregado_id));
  }

  it('responde igual com conta, sem conta e só com convite, nunca antes de 500 ms', async () => {
    const { loja, email } = await donoComSenha();
    const soConvite = `dona-${randomUUID().slice(0, 8)}@redefinir.exemplo`;
    const { id: lojaConvite } = await cadastrarLoja(soConvite);
    for (const endereco of [email, 'ninguem@redefinir.exemplo', soConvite]) {
      const inicio = performance.now();
      const resposta = await pedir(endereco);
      // O temporizador do Node pode adiantar 1 ms.
      expect(performance.now() - inicio, endereco).toBeGreaterThanOrEqual(498);
      expect([resposta.statusCode, resposta.body], endereco).toEqual([204, '']);
    }
    expect(await tokens(loja)).toHaveLength(1);
    expect(await tokens(lojaConvite)).toEqual([]);
  });

  it('só 3 links por hora, mesmo com pedidos simultâneos; usar um invalida os outros', async () => {
    const { loja, email } = await donoComSenha();
    const respostas = await Promise.all(Array.from({ length: 5 }, () => pedir(email)));
    expect(respostas.map((r) => r.statusCode)).toEqual([204, 204, 204, 204, 204]);
    const [primeiro, segundo, terceiro, ...outros] = await tokens(loja);
    expect(outros).toEqual([]);
    // O mais antigo ainda vale: um pedido novo não derruba os anteriores.
    expect((await redefinir(primeiro!)).statusCode).toBe(204);
    for (const token of [primeiro!, segundo!, terceiro!]) {
      const recusado = await redefinir(token);
      expect(recusado.statusCode).toBe(400);
      expect(recusado.json()).not.toHaveProperty('problemas');
    }
    // Usados e revogados não contam no teto: quem teve a senha trocada por outro recupera a conta.
    await pedir(email);
    const novo = (await tokens(loja))[3];
    expect((await redefinir(novo!, PRIMEIRA)).statusCode).toBe(204);
  });

  it('duas trocas simultâneas: com o mesmo link ou com links diferentes, só uma vale', async () => {
    const { loja, email } = await donoComSenha();
    await pedir(email);
    const [unico] = await tokens(loja);
    const mesmo = await Promise.all([redefinir(unico!), redefinir(unico!)]);
    expect(mesmo.map((r) => r.statusCode).sort()).toEqual([204, 400]);

    await pedir(email);
    await pedir(email);
    const [, a, b] = await tokens(loja);
    const diferentes = await Promise.all([redefinir(a!), redefinir(b!)]);
    expect(diferentes.map((r) => r.statusCode).sort()).toEqual([204, 400]);
  });

  it('link vencido não vale; token de convite não redefine, e o contrário', async () => {
    const { loja, email } = await donoComSenha();
    await pedir(email);
    const [token] = await tokens(loja);
    const convite = { convite: token, senha: NOVA };
    expect(
      (await post('/painel/auth/definir-senha', convite, undefined, ORIGEM_PAINEL)).statusCode,
    ).toBe(400);
    const { id: outra } = await cadastrarLoja(`dona-${randomUUID().slice(0, 8)}@redefinir.exemplo`);
    expect((await redefinir(await tokenDoConviteAberto(outra))).statusCode).toBe(400);

    await mudarComoDono(
      'redefinicoes_senha',
      "update redefinicoes_senha set expira_em = now() - interval '1 second' where usuario_id = (select usuario_id from membros_loja where tenant_id = $1 limit 1)",
      [loja],
    );
    expect((await redefinir(token!)).statusCode).toBe(400);
    expect((await entrar(email, PRIMEIRA)).statusCode).toBe(200);
  });

  it('derruba as sessões abertas e tira a conta do atraso', async () => {
    const { loja, email } = await donoComSenha();
    const cookie = await entrarLojista(email, PRIMEIRA);
    const chaves = () => redis.keys('limite:login:lojista:*');
    const antes = new Set(await chaves());
    for (let i = 0; i < 5; i++) await entrar(email, 'senha-errada-qualquer');
    const daConta = (await chaves()).filter((c) => !antes.has(c) && /:(falhas|atraso):/.test(c));
    expect(daConta).toHaveLength(2);
    // O atraso real é de 1 s: alongado, só a limpeza deixa a senha nova entrar.
    for (const chave of daConta) await redis.pexpire(chave, 60_000);
    expect((await entrar(email, PRIMEIRA)).statusCode).toBe(429);

    await pedir(email);
    const [token] = await tokens(loja);
    expect((await redefinir(token!)).statusCode).toBe(204);
    expect(await redis.exists(...daConta)).toBe(0);
    expect((await get('/painel/auth/sessao', cookie)).statusCode).toBe(401);
    expect((await entrar(email, NOVA)).statusCode).toBe(200);
    expect((await entrar(email, PRIMEIRA)).statusCode).toBe(401);
  });

  it('login conferido com a senha antiga não deixa sessão se a troca terminou antes dela', async () => {
    const { loja, email } = await donoComSenha();
    await pedir(email);
    const [token] = await tokens(loja);
    const sessoes = app.get(SessoesService);
    const criar = sessoes.criar.bind(sessoes);
    const espiao = vi.spyOn(sessoes, 'criar').mockImplementationOnce(async (...args) => {
      // A troca inteira (com a revogação) acontece entre a conferência da senha e a sessão.
      expect((await redefinir(token!)).statusCode).toBe(204);
      return criar(...args);
    });
    try {
      const resposta = await entrar(email, PRIMEIRA);
      expect(resposta.statusCode).toBe(401);
      expect(resposta.cookies).toEqual([]);
    } finally {
      espiao.mockRestore();
    }
  });

  const trocar = (cookie: string, senhaAtual: string, senhaNova = NOVA) =>
    post('/painel/auth/trocar-senha', { senhaAtual, senhaNova }, cookie, ORIGEM_PAINEL);

  it('troca logado: renova esta sessão, derruba as outras e invalida os links abertos', async () => {
    const { loja, email } = await donoComSenha();
    const [aqui, outro] = [
      await entrarLojista(email, PRIMEIRA),
      await entrarLojista(email, PRIMEIRA),
    ];
    await pedir(email);
    const resposta = await trocar(aqui, PRIMEIRA);
    expect([resposta.statusCode, resposta.body]).toEqual([204, '']);
    const novo = cookieDe(resposta, '__Host-sessao_lojista');
    expect(resposta.cookies[0]).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict' });
    expect((await get('/painel/auth/sessao', novo)).statusCode).toBe(200);
    for (const antigo of [aqui, outro]) {
      expect((await get('/painel/auth/sessao', antigo)).statusCode).toBe(401);
    }
    const [token] = await tokens(loja);
    expect((await redefinir(token!, 'casaco-de-la-verde')).statusCode).toBe(400);
    expect((await entrar(email, PRIMEIRA)).statusCode).toBe(401);
    expect((await entrar(email, NOVA)).statusCode).toBe(200);
    expect(await eventosDeSenha(poolPlataforma, loja, 'senha.alterada')).toHaveLength(1);
  });

  it('troca logado: senha atual errada é 400 no campo e entra no atraso do login', async () => {
    const { loja, email } = await donoComSenha();
    const cookie = await entrarLojista(email, PRIMEIRA);
    for (let i = 0; i < 5; i++) {
      const errada = await trocar(cookie, 'senha-errada-qualquer');
      expect(errada.statusCode).toBe(400);
      expect(errada.json()).toMatchObject({ problemas: [{ campo: 'senhaAtual' }] });
      expect(errada.cookies).toEqual([]);
    }
    expect((await trocar(cookie, PRIMEIRA)).statusCode).toBe(429);
    expect((await get('/painel/auth/sessao', cookie)).statusCode).toBe(200);
    expect(await eventosDeSenha(poolPlataforma, loja, 'senha.alterada')).toEqual([]);
  });

  it('troca logado: sem sessão é 401; senha igual à atual ou fraca é 400', async () => {
    const { email } = await donoComSenha();
    const cookie = await entrarLojista(email, PRIMEIRA);
    expect((await trocar('', PRIMEIRA)).statusCode).toBe(401);
    for (const nova of [PRIMEIRA, 'curta']) {
      const recusada = await trocar(cookie, PRIMEIRA, nova);
      expect(recusada.statusCode).toBe(400);
      expect(recusada.json()).toMatchObject({ problemas: [{ campo: 'senhaNova' }] });
    }
    expect((await entrar(email, PRIMEIRA)).statusCode).toBe(200);
  });

  it('troca logado: se a senha mudou depois de conferida, nada é trocado', async () => {
    const { loja, email } = await donoComSenha();
    const cookie = await entrarLojista(email, PRIMEIRA);
    await pedir(email);
    const [token] = await tokens(loja);
    const credenciais = app.get(CredenciaisLojista, { strict: false });
    const original = credenciais.trocarSenha.bind(credenciais);
    const espiao = vi.spyOn(credenciais, 'trocarSenha').mockImplementationOnce(async (...args) => {
      expect((await redefinir(token!, 'casaco-de-la-verde')).statusCode).toBe(204);
      return original(...args);
    });
    try {
      const resposta = await trocar(cookie, PRIMEIRA);
      expect(resposta.statusCode).toBe(400);
      expect(resposta.cookies).toEqual([]);
    } finally {
      espiao.mockRestore();
    }
    expect((await entrar(email, 'casaco-de-la-verde')).statusCode).toBe(200);
  });

  it('troca logado: se outra troca termina antes da sessão nova, nenhuma sessão fica', async () => {
    const { loja, email } = await donoComSenha();
    const cookie = await entrarLojista(email, PRIMEIRA);
    const sessoes = app.get(SessoesService);
    const criar = sessoes.criar.bind(sessoes);
    const espiao = vi.spyOn(sessoes, 'criar').mockImplementationOnce(async (...args) => {
      // O link é pedido aqui: a própria troca invalida os que já estavam abertos.
      await pedir(email);
      const [token] = await tokens(loja);
      expect((await redefinir(token!, 'casaco-de-la-verde')).statusCode).toBe(204);
      return criar(...args);
    });
    try {
      const resposta = await trocar(cookie, PRIMEIRA);
      expect(resposta.statusCode).toBe(401);
      expect(resposta.cookies).toEqual([]);
    } finally {
      espiao.mockRestore();
    }
    expect((await get('/painel/auth/sessao', cookie)).statusCode).toBe(401);
  });

  it('teto de 10 pedidos por IP em 15 min', async () => {
    const chamar = () =>
      app.inject({
        method: 'POST',
        url: '/painel/auth/esqueci-senha',
        payload: { email: 'ninguem@redefinir.exemplo' },
        remoteAddress: '10.255.255.1',
        headers: { origin: ORIGEM_PAINEL },
      });
    const respostas = await Promise.all(Array.from({ length: 11 }, chamar));
    expect(respostas.filter((r) => r.statusCode === 204)).toHaveLength(10);
    expect(respostas.filter((r) => r.statusCode === 429)).toHaveLength(1);
  });

  it('a auditoria registra o pedido e as trocas, sem e-mail nem token', async () => {
    const { loja, email } = await donoComSenha();
    await pedir(email);
    const [token] = await tokens(loja);
    await redefinir(token!);
    await trocar(await entrarLojista(email, NOVA), NOVA, PRIMEIRA);
    const [troca] = await eventosDeSenha(poolPlataforma, loja, 'senha.alterada');
    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<{ acao: string; dados: unknown }>(
        "select acao, dados from auditoria_plataforma where ator_id = $1 and acao like 'senha.%' order by criado_em",
        [troca!.agregado_id],
      ),
    );
    expect(rows).toEqual([
      { acao: 'senha.redefinicao_solicitada', dados: {} },
      { acao: 'senha.alterada', dados: { origem: 'link' } },
      { acao: 'senha.alterada', dados: { origem: 'painel' } },
    ]);
  });
});

describe('login da equipe com segundo fator', () => {
  it('a sessão do administrador traz o papel e as permissões', async () => {
    const sessao = sessaoEquipeRespostaSchema.parse(
      (await get('/master/auth/sessao', cookieAdmin)).json(),
    );
    expect(sessao.usuario).toMatchObject({ id: administrador.id, papel: 'administrador' });
    expect(sessao.permissoes).toContain('lojas.convidar_dono');
    expect(codigosAdmin).toHaveLength(10);
  });

  it('a sessão pendente (só a senha) não abre o Master', async () => {
    const entrada = await post('/master/auth/entrar', { email: administrador.email, senha: SENHA });
    expect(entrada.json()).toEqual({ etapa: 'segundo_fator' });
    const pendente = cookieDe(entrada, '__Host-pre2fa_equipe');
    expect((await get('/master/lojas', pendente)).statusCode).toBe(401);
    const trocado = pendente.replace('__Host-pre2fa_equipe', '__Host-sessao_equipe');
    expect((await get('/master/lojas', trocado)).statusCode).toBe(401);
  });

  it('o mesmo código TOTP não vale duas vezes; o do período seguinte vale', async () => {
    const entrar = async () =>
      cookieDe(
        await post('/master/auth/entrar', { email: administrador.email, senha: SENHA }),
        '__Host-pre2fa_equipe',
      );
    const primeiro = await entrar();
    const usado = codigo(segredoAdmin, 30);
    const ok = await post('/master/auth/segundo-fator', { codigo: usado }, primeiro);
    expect(ok.statusCode).toBe(200);
    // Sessão nova: token diferente do pendente.
    expect(cookieDe(ok, '__Host-sessao_equipe')).not.toContain(primeiro.split('=')[1]);

    const segundo = await entrar();
    const replay = await post('/master/auth/segundo-fator', { codigo: usado }, segundo);
    expect(replay.statusCode).toBe(401);
  });

  it('código de recuperação vale uma única vez', async () => {
    const entrar = async () =>
      cookieDe(
        await post('/master/auth/entrar', { email: administrador.email, senha: SENHA }),
        '__Host-pre2fa_equipe',
      );
    const recuperacao = codigosAdmin[0]!;
    expect(
      (await post('/master/auth/segundo-fator', { codigo: recuperacao }, await entrar()))
        .statusCode,
    ).toBe(200);
    expect(
      (await post('/master/auth/segundo-fator', { codigo: recuperacao }, await entrar()))
        .statusCode,
    ).toBe(401);
  });

  it('5 códigos errados destroem a sessão pendente', async () => {
    // Usuário próprio: o administrador já gastou parte do limite por usuário (10 em 15 min).
    const { segredo } = await cadastrarEquipe(financeiro.email);
    const entrada = await post('/master/auth/entrar', { email: financeiro.email, senha: SENHA });
    const pendente = cookieDe(entrada, '__Host-pre2fa_equipe');
    for (let i = 0; i < 5; i++) {
      expect(
        (await post('/master/auth/segundo-fator', { codigo: '000000' }, pendente)).statusCode,
      ).toBe(401);
    }
    const certo = await post(
      '/master/auth/segundo-fator',
      { codigo: codigo(segredo, 60) },
      pendente,
    );
    expect(certo.statusCode).toBe(401);
    expect(certo.json()).toMatchObject({ message: 'Muitas tentativas. Entre de novo.' });
  });

  it('usuário inativo recebe a resposta genérica de credencial inválida', async () => {
    const resposta = await post('/master/auth/entrar', {
      email: administradorInativo.email,
      senha: SENHA,
    });
    expect(resposta.statusCode).toBe(401);
    expect(resposta.json()).toMatchObject({ message: 'E-mail ou senha incorretos.' });
  });

  it('sem cadastro liberado, a senha certa não leva ao cadastro do segundo fator (403)', async () => {
    const id = randomUUID();
    const email = `novo-${id.slice(0, 8)}@plataforma.exemplo`;
    const hash = await gerarHashSenha(SENHA);
    await naLoja(poolPlataforma, null, async (c) => {
      await c.query(
        `insert into usuarios_equipe (id, nome, email, papel) values ($1, 'Novo', $2, 'suporte')`,
        [id, email],
      );
      await c.query('insert into credenciais_equipe (usuario_id, hash_senha) values ($1, $2)', [
        id,
        hash,
      ]);
    });
    const resposta = await post('/master/auth/entrar', { email, senha: SENHA });
    expect(resposta.statusCode).toBe(403);
    expect(resposta.cookies.find((c) => c.name === '__Host-pre2fa_equipe')).toBeUndefined();
  });

  it('usuário desativado depois do login perde o acesso na hora', async () => {
    const { cookie } = await cadastrarEquipe(somenteLeitura.email);
    expect((await get('/master/lojas', cookie)).statusCode).toBe(200);
    await naLoja(poolPlataforma, null, (c) =>
      c.query('update usuarios_equipe set ativo = false where id = $1', [somenteLeitura.id]),
    );
    expect((await get('/master/lojas', cookie)).statusCode).toBe(403);
  });

  it('a auditoria registra os logins sem e-mail, senha ou código', async () => {
    const { rows } = await naLoja(poolPlataforma, null, (c) =>
      c.query<{ acao: string; dados: unknown }>(
        `select acao, dados from auditoria_plataforma where ator_id = $1 and acao like 'auth.%'`,
        [administrador.id],
      ),
    );
    const acoes = rows.map((r) => r.acao);
    expect(acoes).toEqual(
      expect.arrayContaining(['auth.2fa_cadastrado', 'auth.entrou', 'auth.falhou']),
    );
    const texto = JSON.stringify(rows);
    expect(texto).not.toContain(administrador.email);
    expect(texto).not.toContain(SENHA);
    expect(texto).not.toContain(codigosAdmin[0]);
  });
});
