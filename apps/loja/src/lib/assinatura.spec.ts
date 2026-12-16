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
    });
    expect(cabecalhos).toEqual({
      [CABECALHOS_VITRINE.host]: 'aurora.lojas.teste',
      [CABECALHOS_VITRINE.ip]: '0.0.0.0',
      [CABECALHOS_VITRINE.momento]: '1797400000000',
      [CABECALHOS_VITRINE.assinatura]:
        'd3cf6cd96b3bb955631c86e722c836a5b8f83d1198d86f9ab2d3688f51ce6a1b',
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
});
