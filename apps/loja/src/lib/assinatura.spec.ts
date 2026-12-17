import { CABECALHOS_VITRINE, RESUMO_CORPO_VAZIO } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { cabecalhosAssinados, resumoCorpo } from './assinatura';

const chave = Buffer.from('ZGVzZW52b2x2aW1lbnRvLWNoYXZlLXZpdHJpbmUtMzI=', 'base64');

describe('assinatura das chamadas /vitrine', () => {
  it('gera o mesmo HMAC que a API confere (vetor fixo também testado na API)', () => {
    const cabecalhos = cabecalhosAssinados(chave, {
      momento: '1797400000000',
      metodo: 'GET',
      caminho: '/vitrine/produtos?categoria=vestidos&ordem=menor_preco',
      host: 'aurora.lojas.teste',
      ip: '0.0.0.0',
      corpo: RESUMO_CORPO_VAZIO,
      carrinho: '',
      idempotencia: '',
    });
    expect(cabecalhos).toEqual({
      [CABECALHOS_VITRINE.host]: 'aurora.lojas.teste',
      [CABECALHOS_VITRINE.ip]: '0.0.0.0',
      [CABECALHOS_VITRINE.momento]: '1797400000000',
      [CABECALHOS_VITRINE.assinatura]:
        'b43ca6f9021d0a17b0a809c7b8e49380cebf67f50d1ebfaeee91df829bc8eaee',
    });
  });

  it('o token do carrinho vai no cabeçalho e o corpo entra no resumo', () => {
    const token = 'a'.repeat(43);
    const partes = {
      momento: '1797400000000',
      metodo: 'POST',
      caminho: '/vitrine/carrinho/itens',
      host: 'aurora.lojas.teste',
      ip: '203.0.113.7',
      corpo: resumoCorpo('{"quantidade":1}'),
      carrinho: token,
      idempotencia: '',
    };
    const cabecalhos = cabecalhosAssinados(chave, partes);
    expect(cabecalhos[CABECALHOS_VITRINE.carrinho]).toBe(token);
    const outroCorpo = cabecalhosAssinados(chave, {
      ...partes,
      corpo: resumoCorpo('{"quantidade":2}'),
    });
    expect(outroCorpo[CABECALHOS_VITRINE.assinatura]).not.toBe(
      cabecalhos[CABECALHOS_VITRINE.assinatura],
    );
    expect(resumoCorpo(undefined)).toBe(RESUMO_CORPO_VAZIO);
  });

  it('a Idempotency-Key vai no cabeçalho e muda a assinatura (v3)', () => {
    const partes = {
      momento: '1797400000000',
      metodo: 'POST',
      caminho: '/vitrine/checkout',
      host: 'aurora.lojas.teste',
      ip: '203.0.113.7',
      corpo: resumoCorpo('{}'),
      carrinho: 'a'.repeat(43),
      idempotencia: '0b8f6c1e-3c1a-4c7e-9a52-1f0e2d3c4b5a',
    };
    const com = cabecalhosAssinados(chave, partes);
    expect(com[CABECALHOS_VITRINE.idempotencia]).toBe(partes.idempotencia);
    const outra = cabecalhosAssinados(chave, {
      ...partes,
      idempotencia: '1b8f6c1e-3c1a-4c7e-9a52-1f0e2d3c4b5a',
    });
    expect(outra[CABECALHOS_VITRINE.assinatura]).not.toBe(com[CABECALHOS_VITRINE.assinatura]);
    const sem = cabecalhosAssinados(chave, { ...partes, idempotencia: '' });
    expect(sem[CABECALHOS_VITRINE.idempotencia]).toBeUndefined();
  });
});
