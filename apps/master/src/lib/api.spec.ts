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
  const modulo = await import('./api');
  return { ...modulo, buscar, location };
}

describe('cliente do Master', () => {
  it('nunca envia x-loja nem x-acesso-assistido', async () => {
    const { api, buscar } = await clienteComResposta(() => Response.json({}));
    await api.requisitar('/master/lojas', z.object({}));
    await api.executar('/master/lojas/1/ativar', { metodo: 'POST', corpo: {} });
    await api.executar('/master/equipe/1/link', { metodo: 'POST', corpo: {} });
    expect(buscar).toHaveBeenCalledTimes(3);
    for (const [, opcoes] of buscar.mock.calls) {
      expect(new Headers(opcoes.headers).has('x-loja')).toBe(false);
      expect(new Headers(opcoes.headers).has('x-acesso-assistido')).toBe(false);
      expect(opcoes.credentials).toBe('include');
    }
  });

  it('401 leva a /entrar', async () => {
    const { api, location } = await clienteComResposta(() => Response.json({}, { status: 401 }));
    await expect(api.executar('/master/lojas')).rejects.toMatchObject({ status: 401 });
    expect(location.href).toBe('/entrar');
  });

  it('sessão recusada pelo guard (403) leva à entrada; falha de rede ou do servidor, não', async () => {
    const { sessaoNaoVale, ErroApi } = await clienteComResposta(() => Response.json({}));
    const vale = (status: number) => sessaoNaoVale(new ErroApi('http', status, {}));
    expect([401, 403].map(vale)).toEqual([true, true]);
    expect([0, 429, 500].map(vale)).toEqual([false, false, false]);
  });

  it('leva o aviso a /entrar, sem recarregar quem já está lá', async () => {
    const fora = await clienteComResposta(() => Response.json({}), '/definir-senha');
    fora.irParaEntrar('?senha=definida');
    expect(fora.location.href).toBe('/entrar?senha=definida');
    vi.resetModules();
    const dentro = await clienteComResposta(() => Response.json({}), '/entrar');
    dentro.irParaEntrar();
    expect(dentro.location.href).toBe('');
  });

  it('401 com semRedirecionar fica na tela', async () => {
    const { api, location } = await clienteComResposta(() => Response.json({}, { status: 401 }));
    await expect(
      api.executar('/master/auth/entrar', { semRedirecionar: true }),
    ).rejects.toMatchObject({ status: 401 });
    expect(location.href).toBe('');
  });
});
