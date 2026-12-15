import { describe, expect, it } from 'vitest';
import { buscarSaude } from './saude';

const corpoOk = {
  status: 'ok',
  servico: 'api',
  versao: '1.0.0',
  encerrando: false,
  dependencias: {
    postgres: { status: 'ok', latenciaMs: 2 },
    redis: { status: 'ok', latenciaMs: 1 },
  },
};

function fetchFalso(corpo: unknown, status = 200): typeof fetch {
  return () => Promise.resolve(new Response(JSON.stringify(corpo), { status }));
}

describe('buscarSaude', () => {
  it('devolve os dados validados pelo contrato', async () => {
    const resultado = await buscarSaude('https://api.exemplo.test', fetchFalso(corpoOk));
    expect(resultado).toEqual({ tipo: 'resposta', dados: corpoOk });
  });

  it('aceita o corpo do 503 (API não pronta)', async () => {
    const corpo = { ...corpoOk, status: 'falha', encerrando: true };
    const resultado = await buscarSaude('https://api.exemplo.test', fetchFalso(corpo, 503));
    expect(resultado).toMatchObject({ tipo: 'resposta', dados: { status: 'falha' } });
  });

  it('rejeita resposta fora do contrato', async () => {
    const resultado = await buscarSaude('https://api.exemplo.test', fetchFalso({ ok: true }));
    expect(resultado).toEqual({ tipo: 'erro', motivo: 'resposta fora do contrato' });
  });

  it('informa quando a URL da API não foi configurada', async () => {
    expect(await buscarSaude(undefined)).toMatchObject({ tipo: 'erro' });
  });

  it('informa quando a API está inacessível', async () => {
    const falha: typeof fetch = () => Promise.reject(new TypeError('failed to fetch'));
    expect(await buscarSaude('https://api.exemplo.test', falha)).toEqual({
      tipo: 'erro',
      motivo: 'API inacessível',
    });
  });
});
