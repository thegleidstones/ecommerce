import { CABECALHOS_VITRINE } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { cabecalhosAssinados } from './assinatura';

describe('assinatura das chamadas /vitrine', () => {
  it('gera o mesmo HMAC que a API confere (vetor fixo também testado na API)', () => {
    const chave = Buffer.from('ZGVzZW52b2x2aW1lbnRvLWNoYXZlLXZpdHJpbmUtMzI=', 'base64');
    const cabecalhos = cabecalhosAssinados(chave, {
      momento: '1797400000000',
      metodo: 'GET',
      caminho: '/vitrine/produtos?categoria=vestidos&ordem=menor_preco',
      host: 'aurora.lojas.teste',
      ip: '0.0.0.0',
    });
    expect(cabecalhos).toEqual({
      [CABECALHOS_VITRINE.host]: 'aurora.lojas.teste',
      [CABECALHOS_VITRINE.ip]: '0.0.0.0',
      [CABECALHOS_VITRINE.momento]: '1797400000000',
      [CABECALHOS_VITRINE.assinatura]:
        'eef7e66b3f90f63497a2cde3e7b246338af4b9b5505c6d9b62ed8c56e460d125',
    });
  });
});
