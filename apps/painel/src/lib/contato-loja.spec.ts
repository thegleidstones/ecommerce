import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import { formularioContatoSchema, lerContatoLoja, salvarContatoLoja } from './contato-loja';

describe('contato da loja', () => {
  it('campo vazio vira null; preenchido, sai normalizado; inválido, recusado', () => {
    expect(formularioContatoSchema.parse({ email: '' })).toEqual({ email: null });
    expect(formularioContatoSchema.parse({ email: '  ' })).toEqual({ email: null });
    expect(formularioContatoSchema.parse({ email: ' Oi@Aurora.Exemplo ' })).toEqual({
      email: 'oi@aurora.exemplo',
    });
    expect(formularioContatoSchema.safeParse({ email: 'oi@' }).success).toBe(false);
  });

  it('lê com GET e grava com PUT em /painel/loja/contato', async () => {
    const chamadas: unknown[] = [];
    const buscar = vi.fn<typeof fetch>((url, init) => {
      chamadas.push([
        init?.method,
        new URL(url instanceof Request ? url.url : url.toString()).pathname,
        init?.body,
      ]);
      return Promise.resolve(new Response('{"email":null}', { status: 200 }));
    });
    const api = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
    expect(await lerContatoLoja(api)).toEqual({ email: null });
    await salvarContatoLoja(api, { email: null });
    expect(chamadas).toEqual([
      ['GET', '/painel/loja/contato', undefined],
      ['PUT', '/painel/loja/contato', '{"email":null}'],
    ]);
  });
});
