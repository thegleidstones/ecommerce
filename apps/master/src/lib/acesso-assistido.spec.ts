import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const LOJA = '0b8f8c7e-5d8a-4f4e-9f61-2f1d8c1a7b10';
const ACESSO = '6f2c1a9e-3b4d-4c8e-9a1f-7d2e5b8c0a11';
const DESTINO = `http://painel.teste/acesso-assistido#loja=${LOJA}&acesso=${ACESSO}`;

function novaAba() {
  return { opener: {} as unknown, closed: false, close: vi.fn(), location: { replace: vi.fn() } };
}

async function preparar(aba: ReturnType<typeof novaAba> | null, resposta: () => Response) {
  const abrir = vi.fn(() => aba);
  const buscar = vi.fn((_url: URL, _opcoes: RequestInit) => {
    // A aba já está aberta, e sem ligação com o Master, quando a API é chamada.
    expect(abrir).toHaveBeenCalledOnce();
    expect(aba?.opener).toBeNull();
    return Promise.resolve(resposta());
  });
  vi.stubGlobal('window', { open: abrir, location: { pathname: '/lojas/detalhe', href: '' } });
  vi.stubGlobal('fetch', buscar);
  return { ...(await import('./acesso-assistido')), abrir, buscar };
}

const criado = () =>
  Response.json({ id: ACESSO, expiraEm: '2026-12-22T15:00:00.000Z' }, { status: 201 });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api.teste');
  vi.stubEnv('NEXT_PUBLIC_PAINEL_URL', 'http://painel.teste');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('abrir o painel da loja', () => {
  it('inicia o acesso e leva a aba ao painel, com loja e acesso no fragmento', async () => {
    const aba = novaAba();
    const { abrirPainelDaLoja, buscar } = await preparar(aba, criado);
    await abrirPainelDaLoja(LOJA, { motivo: 'chamado', chamado: 'SUP-1' });
    expect(String(buscar.mock.calls[0]![0])).toBe(
      `http://api.teste/master/lojas/${LOJA}/acesso-assistido`,
    );
    expect(buscar.mock.calls[0]![1].body).toBe('{"motivo":"chamado","chamado":"SUP-1"}');
    expect(aba.location.replace).toHaveBeenCalledExactlyOnceWith(DESTINO);
    expect(aba.close).not.toHaveBeenCalled();
  });

  it('aba bloqueada: erro, sem criar acesso', async () => {
    const { abrirPainelDaLoja, buscar } = await preparar(null, criado);
    await expect(abrirPainelDaLoja(LOJA, { motivo: 'outro' })).rejects.toThrow('bloqueou');
    expect(buscar).not.toHaveBeenCalled();
  });

  it('sem o endereço do painel: erro, sem aba nem acesso', async () => {
    vi.stubEnv('NEXT_PUBLIC_PAINEL_URL', '');
    const { abrirPainelDaLoja, abrir, buscar } = await preparar(novaAba(), criado);
    await expect(abrirPainelDaLoja(LOJA, { motivo: 'outro' })).rejects.toThrow('NEXT_PUBLIC');
    expect(abrir).not.toHaveBeenCalled();
    expect(buscar).not.toHaveBeenCalled();
  });

  it('a API recusa: fecha a aba e mostra o erro', async () => {
    const aba = novaAba();
    const { abrirPainelDaLoja } = await preparar(aba, () =>
      Response.json({ message: 'Outro acesso a esta loja acabou de começar.' }, { status: 409 }),
    );
    await expect(abrirPainelDaLoja(LOJA, { motivo: 'outro' })).rejects.toMatchObject({
      status: 409,
    });
    expect(aba.close).toHaveBeenCalledOnce();
    expect(aba.location.replace).not.toHaveBeenCalled();
  });

  it('aba fechada durante a espera: avisa', async () => {
    const aba = { ...novaAba(), closed: true };
    const { abrirPainelDaLoja } = await preparar(aba, criado);
    await expect(abrirPainelDaLoja(LOJA, { motivo: 'outro' })).rejects.toThrow('fechada');
    expect(aba.location.replace).not.toHaveBeenCalled();
  });
});
