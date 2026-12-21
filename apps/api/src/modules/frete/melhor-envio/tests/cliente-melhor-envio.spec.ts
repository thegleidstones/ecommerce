import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ErroProvedorFrete } from '../../provedor-frete.js';
import { ClienteMelhorEnvio, TETO_RESPOSTA_MELHOR_ENVIO } from '../cliente-melhor-envio.js';

const APLICATIVO = {
  clientId: '12',
  clientSecret: 'segredo-do-aplicativo',
  redirectUri: 'https://painel.exemplo/retorno',
};
const ACESSO = 'token-de-acesso-da-loja';
const RENOVACAO = 'token-de-renovacao-da-loja';

function montar(responder: (init: RequestInit) => Response | Promise<Response>, timeoutMs = 1000) {
  const logs: string[] = [];
  const busca = vi.fn(async (_url: string, init: RequestInit) => responder(init));
  const cliente = new ClienteMelhorEnvio({
    urlBase: 'https://provedor.exemplo',
    contato: 'contato@plataforma.exemplo',
    versao: '1.2.3',
    timeoutMs,
    log: { warn: (dados, mensagem) => logs.push(JSON.stringify([dados, mensagem])) },
    fetch: busca as unknown as typeof fetch,
  });
  return { cliente, busca, logs };
}

const json =
  (corpo: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(corpo), { status });

async function erroDe(promessa: Promise<unknown>): Promise<ErroProvedorFrete> {
  const erro = await promessa.then(
    () => null,
    (e: unknown) => e,
  );
  expect(erro).toBeInstanceOf(ErroProvedorFrete);
  return erro as ErroProvedorFrete;
}

describe('ClienteMelhorEnvio', () => {
  it('manda o token, o User-Agent com o contato e não segue redirecionamento', async () => {
    const { cliente, busca } = montar(json([1]));
    expect(await cliente.post(ACESSO, '/api/x', { a: 1 }, z.array(z.number()))).toEqual([1]);
    const [url, init] = busca.mock.calls[0]!;
    expect(url).toBe('https://provedor.exemplo/api/x');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', body: '{"a":1}' });
    expect(init.headers).toMatchObject({
      authorization: `Bearer ${ACESSO}`,
      'user-agent': 'ecommerce-plataforma/1.2.3 (contato@plataforma.exemplo)',
    });
  });

  it.each([
    [401, 'credenciais_invalidas', false],
    [403, 'credenciais_invalidas', false],
    [422, 'requisicao_recusada', false],
    [429, 'limite_provedor', true],
    [500, 'provedor_indisponivel', true],
    [304, 'resposta_invalida', true],
  ])('status %i vira %s, sem corpo do provedor nem token', async (status, codigo, repetivel) => {
    const { cliente, logs } = montar(
      () => new Response(status === 304 ? null : `{"message":"detalhe ${ACESSO}"}`, { status }),
    );
    const erro = await erroDe(cliente.post(ACESSO, '/api/x', {}, z.unknown()));
    expect(erro).toMatchObject({ codigo, repetivel });
    expect(erro.cause).toBeUndefined();
    expect(`${erro.message} ${logs.join()}`).not.toMatch(/detalhe|token-de/);
  });

  it('tempo esgotado e rede: indisponível, sem o erro original', async () => {
    const lento = montar(
      (init) =>
        new Promise((_, recusar) => {
          init.signal!.addEventListener('abort', () => recusar(init.signal!.reason as Error));
        }),
      20,
    );
    expect(await erroDe(lento.cliente.post(ACESSO, '/x', {}, z.unknown()))).toMatchObject({
      codigo: 'provedor_indisponivel',
    });
    expect(lento.logs.join()).toContain('timeout');

    const rede = montar(() => Promise.reject(new Error(`falha ${ACESSO}`)));
    const erro = await erroDe(rede.cliente.post(ACESSO, '/x', {}, z.unknown()));
    expect(erro.cause).toBeUndefined();
    expect(`${erro.message} ${rede.logs.join()}`).not.toContain(ACESSO);
  });

  it('corpo grande demais, que não é JSON ou fora do formato: resposta_invalida', async () => {
    for (const texto of ['x'.repeat(TETO_RESPOSTA_MELHOR_ENVIO + 1), '<html>', '{"a":1}']) {
      const { cliente } = montar(() => new Response(texto));
      const erro = await erroDe(cliente.post(ACESSO, '/x', {}, z.array(z.unknown())));
      expect(erro.codigo).toBe('resposta_invalida');
    }
  });

  it('renovar: manda o refresh token e calcula o vencimento a partir de antes da chamada', async () => {
    const { cliente, busca } = montar(
      json({ access_token: ACESSO, refresh_token: RENOVACAO, expires_in: 60 }),
    );
    const antes = Date.now();
    const tokens = await cliente.renovarTokens(APLICATIVO, 'anterior');
    expect(tokens.credenciais).toEqual({ accessToken: ACESSO, refreshToken: RENOVACAO });
    expect(tokens.expiraEm.getTime()).toBeGreaterThanOrEqual(antes + 60_000);
    expect(tokens.expiraEm.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    expect(JSON.parse(busca.mock.calls[0]![1].body as string)).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'anterior',
      client_id: 12,
      client_secret: APLICATIVO.clientSecret,
      redirect_uri: APLICATIVO.redirectUri,
    });
  });

  it('renovar espera mais que o tempo das outras chamadas', async () => {
    const { cliente } = montar(async () => {
      await new Promise((pronto) => setTimeout(pronto, 60));
      return json({ access_token: ACESSO, refresh_token: RENOVACAO, expires_in: 60 })();
    }, 10);
    await expect(cliente.renovarTokens(APLICATIVO, 'anterior')).resolves.toBeDefined();
  });

  it.each([
    [400, { error: 'invalid_grant' }, 'reautorizar', false],
    [401, { error: 'invalid_request' }, 'reautorizar', false],
    [400, { error: 'invalid_request' }, 'aplicativo_recusado', true],
    [401, { error: 'invalid_client' }, 'aplicativo_recusado', true],
    [401, {}, 'aplicativo_recusado', true],
    [429, {}, 'limite_provedor', true],
    [502, { error: 'invalid_grant' }, 'provedor_indisponivel', true],
  ])('/oauth/token com %i e %j: %s', async (status, corpo, codigo, repetivel) => {
    const { cliente, logs } = montar(json({ ...corpo, message: RENOVACAO }, status));
    const erro = await erroDe(cliente.renovarTokens(APLICATIVO, RENOVACAO));
    expect(erro).toMatchObject({ codigo, repetivel });
    expect(`${erro.message} ${logs.join()}`).not.toMatch(/token-de|segredo-do/);
  });

  it('código de erro que não é um identificador não vai ao log', async () => {
    const { cliente, logs } = montar(json({ error: `Token ${RENOVACAO}` }, 400));
    await erroDe(cliente.renovarTokens(APLICATIVO, RENOVACAO));
    expect(logs.join()).not.toContain(RENOVACAO);
  });
});
