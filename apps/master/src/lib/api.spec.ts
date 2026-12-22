import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function clienteComResposta(resposta: () => Response, pathname = '/lojas') {
  const buscar = vi.fn((_url: URL, _opcoes: RequestInit) => Promise.resolve(resposta()));
  const location = { pathname, href: '' };
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api.teste');
  vi.stubGlobal('fetch', buscar);
  vi.stubGlobal('window', { location });
  // Uma loja escolhida no painel do lojista não pode vazar para as chamadas da equipe.
  vi.stubGlobal('sessionStorage', { getItem: () => 'loja-do-painel' });
  const { api } = await import('./api');
  return { api, buscar, location };
}

describe('cliente do Master', () => {
  it('nunca envia x-loja', async () => {
    const { api, buscar } = await clienteComResposta(() => Response.json({}));
    await api.requisitar('/master/lojas', z.object({}));
    await api.executar('/master/lojas/1/ativar', { metodo: 'POST', corpo: {} });
    expect(buscar).toHaveBeenCalledTimes(2);
    for (const [, opcoes] of buscar.mock.calls) {
      expect(new Headers(opcoes.headers).has('x-loja')).toBe(false);
      expect(opcoes.credentials).toBe('include');
    }
  });

  it('401 leva a /entrar', async () => {
    const { api, location } = await clienteComResposta(() => Response.json({}, { status: 401 }));
    await expect(api.executar('/master/lojas')).rejects.toMatchObject({ status: 401 });
    expect(location.href).toBe('/entrar');
  });

  it('401 com semRedirecionar fica na tela', async () => {
    const { api, location } = await clienteComResposta(() => Response.json({}, { status: 401 }));
    await expect(
      api.executar('/master/auth/entrar', { semRedirecionar: true }),
    ).rejects.toMatchObject({ status: 401 });
    expect(location.href).toBe('');
  });
});
