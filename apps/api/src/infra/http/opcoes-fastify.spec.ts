import { describe, expect, it } from 'vitest';
import { carregarConfiguracao } from '../../config/configuracao.js';
import { gerarRequestId } from './opcoes-fastify.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('x-request-id', () => {
  it('aceita um id recebido com formato seguro', () => {
    expect(gerarRequestId({ headers: { 'x-request-id': 'req_abc-123.XYZ' } })).toBe(
      'req_abc-123.XYZ',
    );
  });

  it.each([
    ['ausente', undefined],
    ['curto demais', 'abc'],
    ['longo demais', 'a'.repeat(65)],
    ['com quebra de linha', 'abcdefgh\nlinha-falsa'],
    ['com espaço e aspas', 'abc def "x"'],
    ['repetido', ['abcdefgh1', 'abcdefgh2']],
  ])('gera um novo quando o recebido está %s', (_rotulo, valor) => {
    expect(gerarRequestId({ headers: { 'x-request-id': valor } })).toMatch(UUID);
  });
});

describe('TRUST_PROXY', () => {
  const base = { DATABASE_URL: 'postgres://u:s@banco:5432/x', REDIS_URL: 'redis://redis:6379' };

  it('por padrão não confia em proxy nenhum', () => {
    expect(carregarConfiguracao(base).TRUST_PROXY).toBe(false);
    expect(carregarConfiguracao({ ...base, TRUST_PROXY: '' }).TRUST_PROXY).toBe(false);
  });

  it('aceita número de saltos ou lista de faixas', () => {
    expect(carregarConfiguracao({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(
      carregarConfiguracao({ ...base, TRUST_PROXY: 'uniquelocal, 10.0.0.0/8' }).TRUST_PROXY,
    ).toEqual(['uniquelocal', '10.0.0.0/8']);
  });

  it('recusa "true" (qualquer origem poderia forjar o IP)', () => {
    expect(() => carregarConfiguracao({ ...base, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
  });
});
