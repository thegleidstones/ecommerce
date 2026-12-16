import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CacheVitrine,
  SEGUNDOS_CACHE,
  campoDoCaminho,
  chaveHost,
  chaveVitrineDaLoja,
  type ClienteRedis,
} from './cache-vitrine';

const H = 'aurora.lojas.teste';

describe('chaves do cache da vitrine', () => {
  it('dados de loja ficam sob tenant:{id}:', () => {
    const id = randomUUID();
    expect(chaveVitrineDaLoja(id.toUpperCase())).toBe(`tenant:${id}:vitrine`);
  });

  it('recusa id que não é UUID e host com caracteres estranhos', () => {
    expect(() => chaveVitrineDaLoja('aurora')).toThrow();
    expect(() => chaveVitrineDaLoja('')).toThrow();
    expect(() => chaveHost('aurora.lojas.localhost:8080')).toThrow();
    expect(() => chaveHost('*')).toThrow();
    expect(chaveHost('aurora.lojas.localhost')).toBe('host:vitrine:aurora.lojas.localhost');
  });

  it('o campo do caminho tem tamanho fixo e não carrega a consulta do visitante', () => {
    const campo = campoDoCaminho(H, `/vitrine/produtos?pagina=${'9'.repeat(5000)}`);
    expect(campo).toMatch(/^[0-9a-f]{64}$/);
  });

  it('o mesmo caminho em outro Host da loja é outro campo', () => {
    expect(campoDoCaminho('a.lojas.teste', '/vitrine/loja')).not.toBe(
      campoDoCaminho('b.lojas.teste', '/vitrine/loja'),
    );
  });
});

describe('Redis fora do ar', () => {
  const quebrado: ClienteRedis = {
    status: 'ready',
    get: () => Promise.reject(new Error('ECONNREFUSED')),
    hget: () => Promise.reject(new Error('ECONNREFUSED')),
    hdel: () => Promise.reject(new Error('ECONNREFUSED')),
    multi: () => {
      throw new Error('ECONNREFUSED');
    },
  };

  it('vira ausência de cache, sem lançar', async () => {
    const cache = new CacheVitrine(quebrado);
    const id = randomUUID();
    await expect(cache.lojaDoHost('aurora.lojas.teste')).resolves.toBeNull();
    await expect(cache.ler(id, H, '/vitrine/loja')).resolves.toBeUndefined();
    await expect(cache.gravar(id, H, '/vitrine/loja', { a: 1 }, { indice: true })).resolves.toBe(
      undefined,
    );
  });

  it('ainda conectando: conta como ausência, sem chamar o Redis', async () => {
    const conectando = { ...quebrado, status: 'connecting' } as ClienteRedis;
    const cache = new CacheVitrine(conectando);
    await expect(cache.lojaDoHost('aurora.lojas.teste')).resolves.toBeNull();
    await expect(cache.ler(randomUUID(), H, '/vitrine/loja')).resolves.toBeUndefined();
  });

  it('sem cliente (dev sem REDIS_URL) não faz nada', async () => {
    const cache = new CacheVitrine(null);
    expect(cache.ligado).toBe(false);
    await expect(cache.ler(randomUUID(), H, '/x')).resolves.toBeUndefined();
  });
});

const REDIS_URL = process.env.REDIS_URL;

describe.skipIf(!REDIS_URL)('com Redis de verdade', () => {
  const redis = new Redis(REDIS_URL ?? '', { lazyConnect: true });
  const cache = new CacheVitrine(redis);

  beforeAll(async () => {
    await redis.connect();
  });
  const lojaA = randomUUID();
  const lojaB = randomUUID();
  const hostA = `a${lojaA.slice(0, 8)}.lojas.teste`;

  afterAll(async () => {
    await redis.del(chaveVitrineDaLoja(lojaA), chaveVitrineDaLoja(lojaB), chaveHost(hostA));
    redis.disconnect();
  });

  it('grava e lê por loja, com TTL no campo e no índice do host', async () => {
    await cache.gravar(lojaA, hostA, '/vitrine/loja', { nome: 'A' }, { indice: true });
    await cache.gravar(lojaA, H, '/vitrine/categorias', { itens: [] });

    expect(await cache.lojaDoHost(hostA)).toBe(lojaA);
    expect(await cache.ler(lojaA, hostA, '/vitrine/loja')).toEqual({ nome: 'A' });

    const [ttlCampo] = await redis.httl(
      chaveVitrineDaLoja(lojaA),
      'FIELDS',
      1,
      campoDoCaminho(hostA, '/vitrine/loja'),
    );
    expect(ttlCampo).toBeGreaterThan(0);
    expect(ttlCampo).toBeLessThanOrEqual(SEGUNDOS_CACHE);
    expect(await redis.ttl(chaveHost(hostA))).toBeGreaterThan(0);
  });

  it('isolamento: o mesmo caminho em outra loja não enxerga o dado', async () => {
    await cache.gravar(lojaA, H, '/vitrine/produtos?ordem=recentes', { itens: ['de A'] });
    expect(await cache.ler(lojaB, H, '/vitrine/produtos?ordem=recentes')).toBeUndefined();
  });

  it('apagar a chave da loja invalida toda a vitrine dela (4b)', async () => {
    await cache.gravar(lojaA, H, '/vitrine/categorias', { itens: [] });
    await redis.del(chaveVitrineDaLoja(lojaA));
    expect(await cache.ler(lojaA, H, '/vitrine/categorias')).toBeUndefined();
  });

  it('endereço que mudou de loja: o dado gravado na chave antiga não vaza para outro Host dela', async () => {
    const outroHost = `b${lojaA.slice(0, 8)}.lojas.teste`;
    await cache.gravar(lojaA, H, '/vitrine/categorias', { itens: ['da loja nova'] });
    expect(await cache.ler(lojaA, outroHost, '/vitrine/categorias')).toBeUndefined();
  });

  it('comando do MULTI com erro: o campo não fica sem TTL', async () => {
    const chave = chaveVitrineDaLoja(lojaB);
    // Chave de outro tipo: o HSET falha dentro do MULTI (o ioredis não lança, devolve o erro).
    await redis.set(chave, 'texto');
    await cache.gravar(lojaB, H, '/y', { a: 1 });
    expect(await redis.type(chave)).toBe('string');
    await redis.del(chave);
  });

  it('valor corrompido conta como ausente', async () => {
    await redis.hset(chaveVitrineDaLoja(lojaB), campoDoCaminho(H, '/x'), '{quebrado');
    expect(await cache.ler(lojaB, H, '/x')).toBeUndefined();
  });
});
