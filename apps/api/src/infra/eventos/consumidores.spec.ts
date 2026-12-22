import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { ContextoRequisicao } from '../contexto/contexto.js';
import { executarJobDaLoja } from '../filas/job-da-loja.js';
import type { DadosJobEvento } from '../filas/filas.js';
import { InvalidacaoVitrineConsumidor } from '../../modules/vitrine/invalidacao-vitrine.consumidor.js';
import { ResolucaoLojaService } from '../../modules/vitrine/resolucao-loja.service.js';
import type { ResolvedorAcesso } from '../banco/resolvedor-acesso.service.js';
import { type ConsumidorEvento, despachar } from './consumidores.js';

const LOJA_A = '0a000000-0000-4000-8000-00000000000a';
const LOJA_B = '0b000000-0000-4000-8000-00000000000b';

function evento(tipo: string, tenantId = LOJA_A): DadosJobEvento {
  return {
    tenantId,
    eventoId: '0e000000-0000-4000-8000-00000000000e',
    tipo,
    agregadoId: '0c000000-0000-4000-8000-00000000000c',
    dados: {},
  };
}

function consumidor(nome: string, tipos: string[], tratar = vi.fn(() => Promise.resolve())) {
  return { nome, tipos, tratar } satisfies ConsumidorEvento;
}

describe('despachar', () => {
  it('entrega só aos consumidores do tipo, em ordem', async () => {
    const a = consumidor('a', ['produto.atualizado']);
    const b = consumidor('b', ['tema.publicado']);
    const c = consumidor('c', ['produto.atualizado', 'tema.publicado']);
    const e = evento('produto.atualizado');

    await expect(despachar([a, b, c], e)).resolves.toEqual(['a', 'c']);
    expect(a.tratar).toHaveBeenCalledWith(e);
    expect(b.tratar).not.toHaveBeenCalled();
    expect(c.tratar).toHaveBeenCalledWith(e);
  });

  it('tipo sem consumidor conclui sem fazer nada', async () => {
    const a = consumidor('a', ['produto.atualizado']);
    await expect(despachar([a], evento('pedido.pago'))).resolves.toEqual([]);
    expect(a.tratar).not.toHaveBeenCalled();
  });

  it('não casa por prefixo: o tipo é exato', async () => {
    const a = consumidor('a', ['produto']);
    await expect(despachar([a], evento('produto.criado'))).resolves.toEqual([]);
  });

  it('erro de um consumidor falha o job (para nova tentativa)', async () => {
    const falha = consumidor(
      'falha',
      ['tema.publicado'],
      vi.fn(() => Promise.reject(new Error('x'))),
    );
    const depois = consumidor('depois', ['tema.publicado']);
    await expect(despachar([falha, depois], evento('tema.publicado'))).rejects.toThrow('x');
    expect(depois.tratar).not.toHaveBeenCalled();
  });
});

describe('InvalidacaoVitrineConsumidor', () => {
  const contexto = new ContextoRequisicao();

  it('apaga só o cache da vitrine da loja do job', async () => {
    const redis = { del: vi.fn(() => Promise.resolve(1)) };
    const consumidorVitrine = new InvalidacaoVitrineConsumidor(contexto, redis);
    const e = evento('produto.atualizado', LOJA_B);

    await executarJobDaLoja(contexto, e, 'job-1', () => consumidorVitrine.tratar());

    expect(redis.del).toHaveBeenCalledExactlyOnceWith(`tenant:${LOJA_B}:vitrine`);
  });

  it('fora de um contexto de loja não apaga nada', async () => {
    const redis = { del: vi.fn(() => Promise.resolve(1)) };
    const consumidorVitrine = new InvalidacaoVitrineConsumidor(contexto, redis);
    await expect(consumidorVitrine.tratar()).rejects.toThrow();
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('trata os eventos do catálogo, do tema e do contato', () => {
    const consumidorVitrine = new InvalidacaoVitrineConsumidor(contexto, { del: vi.fn() });
    expect(consumidorVitrine.tipos).toEqual(
      expect.arrayContaining([
        'produto.atualizado',
        'estoque.alterado',
        'tema.publicado',
        'loja.contato_alterado',
      ]),
    );
  });
});

describe('ResolucaoLojaService: limpeza do cache', () => {
  const fora = { del: vi.fn(() => Promise.reject(new Error('redis fora'))) };
  const resolucao = new ResolucaoLojaService(fora as unknown as Redis, {} as ResolvedorAcesso);

  it('com o Redis fora, o Master segue e o worker falha, para a fila repetir', async () => {
    await expect(resolucao.invalidar('aurora', LOJA_A)).resolves.toBeUndefined();
    await expect(resolucao.apagarCache('aurora', LOJA_A)).rejects.toThrow('redis fora');
    expect(fora.del).toHaveBeenCalledWith('host:sub:aurora', `tenant:${LOJA_A}:vitrine`);
  });
});
