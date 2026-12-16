import { describe, expect, it } from 'vitest';
import { TEMA_PADRAO } from '../tema/tema.js';
import { lojaVitrineSchema, textoAssinaturaVitrine } from './vitrine.js';

const partes = {
  momento: '1797400000000',
  metodo: 'get',
  caminho: '/vitrine/loja',
  host: 'aurora.lojas.teste',
  ip: '203.0.113.7',
};

describe('contrato da vitrine', () => {
  it('monta o texto assinado com versão e método em maiúsculas', () => {
    expect(textoAssinaturaVitrine(partes)).toBe(
      'vitrine-v1\n1797400000000\nGET\n/vitrine/loja\naurora.lojas.teste\n203.0.113.7',
    );
  });

  it('recusa parte com quebra de linha (não dá para forjar outra combinação)', () => {
    expect(() => textoAssinaturaVitrine({ ...partes, host: 'a.teste\nGET' })).toThrow();
    expect(() => textoAssinaturaVitrine({ ...partes, caminho: '/x\r' })).toThrow();
  });

  it('a resposta da loja só tem id, nome, subdomínio e tema', () => {
    const tema = {
      esquema: TEMA_PADRAO.esquema,
      cores: TEMA_PADRAO.cores,
      fonteTitulos: TEMA_PADRAO.fonteTitulos,
      fonteTexto: TEMA_PADRAO.fonteTexto,
      raioBorda: TEMA_PADRAO.raioBorda,
      cabecalho: TEMA_PADRAO.cabecalho,
      rodape: TEMA_PADRAO.rodape,
    };
    const loja = lojaVitrineSchema.parse({
      id: '7d3c5a8e-1b2f-4c6d-9e0a-1f2b3c4d5e6f',
      nome: 'Aurora',
      subdominio: 'aurora',
      documento: '12345678000199',
      tema: { ...tema, versao: 0, logo: null, banners: [], rascunho: {} },
    });
    expect(Object.keys(loja).sort()).toEqual(['id', 'nome', 'subdominio', 'tema']);
    expect(Object.keys(loja.tema)).not.toContain('rascunho');
  });
});
