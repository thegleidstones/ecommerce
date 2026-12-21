import { inspect } from 'node:util';
import { ServiceUnavailableException } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  SECRETA_FALSA,
  SITE_FALSA,
  TurnstileFalso,
} from '../../../../test/apoio/turnstile-falso.js';
import { chaveSecretaDeTeste, chaveSiteDeTeste } from '../chaves-teste-turnstile.js';
import { VerificadorHumanoTurnstile } from '../verificador-humano-turnstile.js';

const TOKEN = 'token-do-visitante';
const SECRETA_TESTE = '1x0000000000000000000000000000000AA';

let turnstile: TurnstileFalso;
let logs: unknown[];

beforeAll(async () => {
  turnstile = await TurnstileFalso.iniciar();
});
afterAll(() => turnstile?.fechar());
afterEach(() => turnstile.limpar());

function verificador(extra: { chaveSecreta?: string; timeoutMs?: number; url?: string } = {}) {
  logs = [];
  return new VerificadorHumanoTurnstile({
    url: turnstile.url,
    chaveSite: SITE_FALSA,
    chaveSecreta: SECRETA_FALSA,
    dominioLojas: 'lojas.teste',
    timeoutMs: 2_000,
    log: { warn: (dados, mensagem) => logs.push({ dados, mensagem }) },
    ...extra,
  });
}

/** 503 com o motivo, sem token nem segredo no erro (inclusive em `cause`) e no log. */
async function esperarIndisponivel(promessa: Promise<boolean>) {
  const erro = await promessa.then(
    () => null,
    (e: unknown) => e,
  );
  expect(erro).toBeInstanceOf(ServiceUnavailableException);
  expect((erro as ServiceUnavailableException).getResponse()).toMatchObject({
    statusCode: 503,
    motivo: 'verificacao_indisponivel',
  });
  expect((erro as Error).cause).toBeUndefined();
  expect(logs).toHaveLength(1);
  const visivel = inspect([erro, logs], { depth: 10 });
  expect(visivel).not.toContain(TOKEN);
  expect(visivel).not.toContain(SECRETA_FALSA);
}

describe('VerificadorHumanoTurnstile', () => {
  it('aprova o desafio resolvido no checkout de uma loja; envia só o segredo e o token', async () => {
    turnstile.emitir(TOKEN, { hostname: 'Aurora.lojas.teste' });
    const v = verificador();
    await expect(v.verificar(TOKEN)).resolves.toBe(true);
    expect(turnstile.chamadas).toEqual([{ secret: SECRETA_FALSA, response: TOKEN }]);
    expect(v.desafio).toEqual({ provedor: 'turnstile', chaveSite: SITE_FALSA });
    expect(logs).toEqual([]);
  });

  it('token ausente: recusa sem chamar a Cloudflare', async () => {
    await expect(verificador().verificar(null)).resolves.toBe(false);
    expect(turnstile.chamadas).toEqual([]);
  });

  it('token desconhecido ou repetido: recusa', async () => {
    await expect(verificador().verificar('inventado')).resolves.toBe(false);
    turnstile.emitir(TOKEN);
    await expect(verificador().verificar(TOKEN)).resolves.toBe(true);
    await expect(verificador().verificar(TOKEN)).resolves.toBe(false);
  });

  it.each([
    ['outra ação', { action: 'login' }, 'action'],
    ['sem ação', { action: undefined }, 'action'],
    ['outro domínio', { hostname: 'exemplo.com' }, 'hostname'],
    ['domínio que só termina parecido', { hostname: 'mal-lojas.teste' }, 'hostname'],
    ['sem hostname', { hostname: undefined }, 'hostname'],
  ])('sucesso com %s: recusa com aviso', async (_nome, desafio, motivo) => {
    turnstile.emitir(TOKEN, desafio);
    await expect(verificador().verificar(TOKEN)).resolves.toBe(false);
    expect(logs).toMatchObject([{ dados: { motivo } }]);
  });

  it('só a chave secreta de teste dispensa action e hostname', async () => {
    turnstile.responderCru('{"success":true,"hostname":"example.com","error-codes":[]}');
    await expect(verificador({ chaveSecreta: SECRETA_TESTE }).verificar(TOKEN)).resolves.toBe(true);
    await expect(verificador().verificar(TOKEN)).resolves.toBe(false);
  });

  it('chave secreta recusada: 503, com o código no log', async () => {
    turnstile.responderCru('{"success":false,"error-codes":["invalid-input-secret"]}', 400);
    await esperarIndisponivel(verificador().verificar(TOKEN));
    expect(logs).toMatchObject([{ dados: { codigos: ['invalid-input-secret'] } }]);
  });

  it.each([
    ['erro interno', '{"success":false,"error-codes":["internal-error"]}', 200],
    ['código novo', '{"success":false,"error-codes":["codigo-novo"]}', 200],
    [
      'recusa junto de erro nosso',
      '{"success":false,"error-codes":["invalid-input-response","bad-request"]}',
      200,
    ],
    ['recusa sem código', '{"success":false}', 200],
    ['não é JSON', '<html>', 200],
    ['fora do formato', '{"success":"sim"}', 200],
    ['sucesso com status de erro', '{"success":true}', 403],
    ['grande demais', `{"success":true,"x":"${'a'.repeat(20_000)}"}`, 200],
    ['recusa com 5xx', '{"success":false,"error-codes":["invalid-input-response"]}', 500],
  ])('%s: 503', async (_nome, corpo, status) => {
    turnstile.responderCru(corpo, status);
    await esperarIndisponivel(verificador().verificar(TOKEN));
  });

  it('5xx, timeout e rede: 503', async () => {
    turnstile.falharCom(502);
    await esperarIndisponivel(verificador().verificar(TOKEN));
    turnstile.limpar();
    turnstile.atrasar(300);
    await esperarIndisponivel(verificador({ timeoutMs: 50 }).verificar(TOKEN));
    expect(logs).toMatchObject([{ dados: { motivo: 'timeout' } }]);
    await esperarIndisponivel(verificador({ url: 'http://127.0.0.1:1/' }).verificar(TOKEN));
    expect(logs).toMatchObject([{ dados: { motivo: 'rede' } }]);
  });

  it('reconhece as chaves de teste publicadas pela Cloudflare', () => {
    for (const n of ['1', '2', '3']) {
      expect(chaveSecretaDeTeste(`${n}x0000000000000000000000000000000AA`)).toBe(true);
    }
    for (const chave of [
      '1x00000000000000000000AA',
      '2x00000000000000000000AB',
      '3x00000000000000000000FF',
    ]) {
      expect(chaveSiteDeTeste(chave)).toBe(true);
    }
    expect(chaveSecretaDeTeste(SECRETA_FALSA)).toBe(false);
    expect(chaveSiteDeTeste(SITE_FALSA)).toBe(false);
  });
});
