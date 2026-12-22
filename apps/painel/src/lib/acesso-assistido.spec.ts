import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ACESSO = {
  id: '6f2c1a9e-3b4d-4c8e-9a1f-7d2e5b8c0a11',
  lojaId: '0b8f8c7e-5d8a-4f4e-9f61-2f1d8c1a7b10',
};
const OUTRA_LOJA = '1c9f8c7e-5d8a-4f4e-9f61-2f1d8c1a7b11';
const CHAVE = 'painel.acesso';
const FIM = '/acesso-assistido/fim?motivo=';

const guardado = new Map<string, string>();
const local = { pathname: '/produtos', search: '', href: '', replace: vi.fn() };
const buscar = vi.fn((_url: URL, _opcoes: RequestInit) => Promise.resolve(Response.json({})));

let acesso: typeof import('./acesso-assistido');
let painel: typeof import('./api');

/** Módulos novos: é o que acontece quando a página recarrega. */
async function recarregar() {
  vi.resetModules();
  acesso = await import('./acesso-assistido');
  painel = await import('./api');
}

const cabecalhos = () => new Headers(buscar.mock.calls.at(-1)![1].headers);
const recusar = (corpo: object, status: number) =>
  buscar.mockImplementation(() => Promise.resolve(Response.json(corpo, { status })));

beforeEach(async () => {
  guardado.clear();
  Object.assign(local, { pathname: '/produtos', href: '' });
  local.replace.mockReset();
  buscar.mockReset();
  buscar.mockImplementation(() => Promise.resolve(Response.json({})));
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api.teste');
  vi.stubGlobal('fetch', buscar);
  vi.stubGlobal('window', { location: local });
  vi.stubGlobal('sessionStorage', {
    getItem: (chave: string) => guardado.get(chave) ?? null,
    setItem: (chave: string, valor: string) => void guardado.set(chave, valor),
    removeItem: (chave: string) => void guardado.delete(chave),
  });
  await recarregar();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('estado da aba', () => {
  it.each(['', '{', 'null', '{"id":"x","lojaId":"y"}', JSON.stringify({ id: ACESSO.id })])(
    'ignora estado inválido: %j',
    (texto) => {
      guardado.set(CHAVE, texto);
      expect(acesso.lerAcesso()).toBeNull();
    },
  );

  it('lê o fragmento só com os dois ids válidos', () => {
    const { id, lojaId } = ACESSO;
    expect(acesso.lerAcessoDoLink(`#loja=${lojaId}&acesso=${id}`)).toEqual(ACESSO);
    for (const ruim of ['', '#', `#loja=${lojaId}`, `#acesso=${id}`, `#loja=x&acesso=${id}`]) {
      expect(acesso.lerAcessoDoLink(ruim)).toBeNull();
    }
  });

  it('conferir não guarda nem redireciona, mesmo com a API recusando', async () => {
    recusar({ mensagem: 'x', motivo: 'acesso_assistido_encerrado' }, 403);
    await expect(acesso.conferirAcesso(ACESSO)).rejects.toMatchObject({ status: 403 });
    expect(cabecalhos().get('x-acesso-assistido')).toBe(ACESSO.id);
    expect(cabecalhos().get('x-loja')).toBe(ACESSO.lojaId);
    expect(guardado.size).toBe(0);
    expect(local.replace).not.toHaveBeenCalled();
  });
});

describe('chamadas à API', () => {
  it('a loja vem do acesso, nunca da escolhida pelo lojista', async () => {
    guardado.set(painel.CHAVE_LOJA, OUTRA_LOJA);
    await painel.api.executar('/painel/produtos');
    expect(cabecalhos().get('x-loja')).toBe(OUTRA_LOJA);
    expect(cabecalhos().has('x-acesso-assistido')).toBe(false);

    acesso.guardarAcesso(ACESSO);
    await painel.api.executar('/painel/produtos');
    expect(cabecalhos().get('x-loja')).toBe(ACESSO.lojaId);
    expect(cabecalhos().get('x-acesso-assistido')).toBe(ACESSO.id);
  });

  it('depois do fim, uma chamada atrasada ainda leva o acesso', async () => {
    acesso.guardarAcesso(ACESSO);
    const cliente = painel.clienteDaLoja(ACESSO.lojaId);
    acesso.irParaFim('encerrado');
    expect(guardado.has(CHAVE)).toBe(false);
    for (const chamar of [cliente, painel.api]) {
      await chamar.executar('/painel/produtos', { metodo: 'POST', corpo: {} });
      expect(cabecalhos().get('x-acesso-assistido')).toBe(ACESSO.id);
      expect(cabecalhos().get('x-loja')).toBe(ACESSO.lojaId);
    }
    await recarregar();
    expect(acesso.lerAcesso()).toBeNull();
  });

  it('sair como lojista esquece o acesso na hora', async () => {
    acesso.guardarAcesso(ACESSO);
    painel.iniciarSaida();
    await painel.api.executar('/painel/auth/sair', { metodo: 'POST' });
    expect(cabecalhos().has('x-acesso-assistido')).toBe(false);
    expect(guardado.size).toBe(0);
  });
});

describe('fim do acesso', () => {
  it('401 com acesso vai à tela de fim; sem ele, a /entrar', async () => {
    recusar({}, 401);
    await expect(painel.api.executar('/x')).rejects.toMatchObject({ status: 401 });
    expect(local.href).toBe('/entrar');
    expect(local.replace).not.toHaveBeenCalled();

    local.href = '';
    acesso.guardarAcesso(ACESSO);
    for (const cliente of [painel.api, painel.clienteDaLoja(ACESSO.lojaId)]) {
      await expect(cliente.executar('/x')).rejects.toMatchObject({ status: 401 });
      expect(local.replace).toHaveBeenLastCalledWith(`${FIM}sessao`);
    }
    expect(local.href).toBe('');
    expect(guardado.has(CHAVE)).toBe(false);
  });

  it('403 do acesso encerrado vai à tela de fim, e vale o primeiro motivo', async () => {
    acesso.guardarAcesso(ACESSO);
    acesso.irParaFim('encerrado');
    recusar({ mensagem: 'x', motivo: 'acesso_assistido_encerrado' }, 403);
    await expect(painel.api.executar('/x')).rejects.toMatchObject({ status: 403 });
    expect(local.replace.mock.calls).toEqual([[`${FIM}encerrado`], [`${FIM}encerrado`]]);

    await recarregar();
    local.replace.mockReset();
    acesso.guardarAcesso(ACESSO);
    await expect(painel.api.executar('/x')).rejects.toMatchObject({ status: 403 });
    expect(local.replace).toHaveBeenCalledExactlyOnceWith(`${FIM}invalido`);
  });

  it('a marca do fim sobrevive a recarregar, até outro acesso ou a escolha de entrar', async () => {
    acesso.guardarAcesso(ACESSO);
    expect(acesso.lerFim()).toBeNull();
    acesso.irParaFim('tempo');
    await recarregar();
    expect(acesso.lerAcesso()).toBeNull();
    expect(acesso.lerFim()).toBe('tempo');

    acesso.guardarAcesso(ACESSO);
    expect(acesso.lerFim()).toBeNull();
    acesso.irParaFim('tempo');
    painel.irParaEntrar();
    expect(acesso.lerFim()).toBeNull();
    expect(local.href).toBe('/entrar');
  });

  it('403 comum fica na tela', async () => {
    acesso.guardarAcesso(ACESSO);
    recusar({ message: 'Forbidden' }, 403);
    await expect(painel.api.executar('/x')).rejects.toMatchObject({ status: 403 });
    expect(local.replace).not.toHaveBeenCalled();
    expect(guardado.has(CHAVE)).toBe(true);
  });

  it('minutos: arredonda para cima e não fica negativo', () => {
    expect(
      [3_600_000, 60_001, 60_000, 1, 0, -5].map((ms) => acesso.minutosRestantes(ms, 0)),
    ).toEqual([60, 2, 1, 1, 0, 0]);
  });
});
