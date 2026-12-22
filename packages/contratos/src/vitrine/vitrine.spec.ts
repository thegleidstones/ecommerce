import { describe, expect, it } from 'vitest';
import { TEMA_PADRAO } from '../tema/tema.js';
import {
  lojaVitrineSchema,
  pagamentoVitrineRespostaSchema,
  RESUMO_CORPO_VAZIO,
  textoAssinaturaVitrine,
} from './vitrine.js';

const partes = {
  momento: '1797400000000',
  metodo: 'get',
  caminho: '/vitrine/loja',
  host: 'aurora.lojas.teste',
  ip: '203.0.113.7',
  corpo: RESUMO_CORPO_VAZIO,
  carrinho: '',
  idempotencia: '',
};

describe('contrato da vitrine', () => {
  it('monta o texto assinado com versão e método em maiúsculas', () => {
    expect(textoAssinaturaVitrine(partes)).toBe(
      `vitrine-v3\n1797400000000\nGET\n/vitrine/loja\naurora.lojas.teste\n203.0.113.7\n${RESUMO_CORPO_VAZIO}\n\n`,
    );
  });

  it('a chave de idempotência entra no texto (v3)', () => {
    const base = textoAssinaturaVitrine(partes);
    const chave = '0b8f6c1e-3c1a-4c7e-9a52-1f0e2d3c4b5a';
    expect(textoAssinaturaVitrine({ ...partes, idempotencia: chave })).toBe(`${base}${chave}`);
    expect(() => textoAssinaturaVitrine({ ...partes, idempotencia: 'a\nb' })).toThrow();
  });

  it('corpo e carrinho entram no texto (trocar um deles muda a assinatura)', () => {
    const base = textoAssinaturaVitrine(partes);
    expect(textoAssinaturaVitrine({ ...partes, corpo: 'a'.repeat(64) })).not.toBe(base);
    expect(textoAssinaturaVitrine({ ...partes, carrinho: 'x'.repeat(43) })).not.toBe(base);
    expect(() => textoAssinaturaVitrine({ ...partes, carrinho: 'a\nb' })).toThrow();
  });

  it('recusa parte com quebra de linha (não dá para forjar outra combinação)', () => {
    expect(() => textoAssinaturaVitrine({ ...partes, host: 'a.teste\nGET' })).toThrow();
    expect(() => textoAssinaturaVitrine({ ...partes, caminho: '/x\r' })).toThrow();
  });

  it('a resposta da loja só tem id, nome, subdomínio, tema e contato (null sem o campo)', () => {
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
    expect(Object.keys(loja).sort()).toEqual(['emailContato', 'id', 'nome', 'subdominio', 'tema']);
    expect(loja.emailContato).toBeNull();
    expect(Object.keys(loja.tema)).not.toContain('rascunho');
  });

  it('as formas de pagamento da vitrine aceitam lista vazia e recusam forma desconhecida', () => {
    expect(pagamentoVitrineRespostaSchema.parse({ metodos: [] }).metodos).toEqual([]);
    expect(pagamentoVitrineRespostaSchema.parse({ metodos: ['pix', 'cartao'] }).metodos).toEqual([
      'pix',
      'cartao',
    ]);
    expect(pagamentoVitrineRespostaSchema.safeParse({ metodos: ['boleto'] }).success).toBe(false);
  });

  it('o desafio anti-robô é null por padrão e só aceita o Turnstile com chave bem formada', () => {
    const ler = (verificacao?: unknown) =>
      pagamentoVitrineRespostaSchema.safeParse({ metodos: ['pix'], verificacao });
    expect(ler().data?.verificacao).toBeNull();
    expect(ler(null).data?.verificacao).toBeNull();
    const desafio = { provedor: 'turnstile', chaveSite: '1x00000000000000000000AA' };
    expect(ler(desafio).data?.verificacao).toEqual(desafio);
    expect(ler({ ...desafio, provedor: 'outro' }).success).toBe(false);
    expect(ler({ ...desafio, chaveSite: '"><script>' }).success).toBe(false);
  });
});
