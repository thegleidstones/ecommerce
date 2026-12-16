import { describe, expect, it } from 'vitest';
import { hostDaRequisicao } from './host';

const DOMINIO = 'lojas.teste';

describe('hostDaRequisicao', () => {
  it('usa o Host quando ele é de uma loja (mesmo com outro X-Forwarded-Host)', () => {
    expect(hostDaRequisicao('Aurora.Lojas.Teste:8080', null, DOMINIO)).toBe('aurora.lojas.teste');
    expect(hostDaRequisicao('aurora.lojas.teste', 'brisa.lojas.teste', DOMINIO)).toBe(
      'aurora.lojas.teste',
    );
  });

  it('fetch interno do Next depois do redirect: vale o X-Forwarded-Host da loja', () => {
    expect(hostDaRequisicao('localhost:3002', 'aurora.lojas.teste:3002', DOMINIO)).toBe(
      'aurora.lojas.teste',
    );
  });

  it('nenhum dos dois é de loja: null', () => {
    expect(hostDaRequisicao('localhost:3002', 'api.lojas.teste', DOMINIO)).toBeNull();
    expect(hostDaRequisicao(null, 'exemplo.com', DOMINIO)).toBeNull();
    expect(hostDaRequisicao(null, null, DOMINIO)).toBeNull();
  });
});
