import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardarDestino, lerDestino, lojaDoLink } from './destino';

const A = { id: '0b8f8c7e-5d8a-4f4e-9f61-2f1d8c1a7b10', nome: 'Aurora' };
const B = { id: '6f2c1a9e-3b4d-4c8e-9a1f-7d2e5b8c0a11', nome: 'Brisa' };

describe('lojaDoLink', () => {
  it('escolhe a loja do link só se ela for da pessoa', () => {
    const link = `/pedidos/detalhe?id=1&loja=${B.id}`;
    expect(lojaDoLink(link, [A, B])).toBe(B);
    expect(lojaDoLink(link.replace(B.id, B.id.toUpperCase()), [A, B])).toBe(B);
    expect(lojaDoLink(link, [A])).toBeUndefined();
  });

  it.each(['/pedidos', '/pedidos?loja=', '/pedidos?loja=x', '?id=1', ''])(
    'sem loja válida: %j',
    (caminho) => {
      expect(lojaDoLink(caminho, [A, B])).toBeUndefined();
    },
  );
});

describe('volta depois de entrar', () => {
  const guardado = new Map<string, string>();
  const local = { pathname: '/pedidos/detalhe', search: `?id=1&loja=${A.id}`, href: '' };

  let api: typeof import('./api');

  beforeEach(async () => {
    // Módulo novo: a saída vale até a página recarregar.
    vi.resetModules();
    api = await import('./api');
    guardado.clear();
    local.pathname = '/pedidos/detalhe';
    local.href = '';
    vi.stubGlobal('window', { location: local });
    vi.stubGlobal('sessionStorage', {
      getItem: (chave: string) => guardado.get(chave) ?? null,
      setItem: (chave: string, valor: string) => void guardado.set(chave, valor),
      removeItem: (chave: string) => void guardado.delete(chave),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sem nada guardado, vai para os produtos', () => {
    expect(lerDestino()).toBe('/produtos');
  });

  it('sem sessão, guarda a página atual com a consulta', () => {
    api.pedirEntrada();
    expect(local.href).toBe('/entrar');
    expect(lerDestino()).toBe(`/pedidos/detalhe?id=1&loja=${A.id}`);
  });

  it('já na tela de entrada, não guarda nem recarrega', () => {
    local.pathname = '/entrar';
    api.pedirEntrada();
    expect(local.href).toBe('');
    expect(lerDestino()).toBe('/produtos');
  });

  it('sair e trocar de loja limpam o que havia, e um 401 atrasado não guarda de novo', () => {
    guardado.set(api.CHAVE_LOJA, A.id);
    api.pedirEntrada();
    api.irParaEntrar('?senha=criada');
    api.pedirEntrada();
    expect(local.href).toBe('/entrar?senha=criada');
    expect(guardado.size).toBe(0);
  });

  it.each([
    '//fora.exemplo/x',
    '/\\fora.exemplo',
    '/\t/fora.exemplo',
    'https://fora.exemplo',
    'javascript:alert(1)',
  ])('não sai do painel: %s', (caminho) => {
    guardarDestino(caminho);
    expect(lerDestino()).toBe('/produtos');
  });
});
