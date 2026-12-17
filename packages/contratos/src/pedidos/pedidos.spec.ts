import { describe, expect, it } from 'vitest';
import { checkoutConflitoSchema, checkoutEntradaSchema } from './checkout.js';

const valido = {
  cliente: {
    email: ' Ana@Exemplo.com ',
    nome: 'Ana Souza',
    cpf: '529.982.247-25',
    telefone: '(11) 98765-4321',
  },
  endereco: {
    cep: '01310-100',
    logradouro: 'Av. Paulista',
    numero: '1000',
    bairro: 'Bela Vista',
    cidade: 'São Paulo',
    uf: 'SP',
  },
  metodoPagamento: 'pix',
  totalEsperadoCentavos: 7990,
};

describe('contrato do checkout', () => {
  it('normaliza e-mail, CPF, telefone e CEP', () => {
    const r = checkoutEntradaSchema.parse(valido);
    expect(r.cliente).toEqual({
      email: 'ana@exemplo.com',
      nome: 'Ana Souza',
      cpf: '52998224725',
      telefone: '11987654321',
    });
    expect(r.endereco.cep).toBe('01310100');
  });

  it('recusa CPF inválido, UF desconhecida e telefone sem DDD', () => {
    const com = (cliente: object, endereco: object = {}) =>
      checkoutEntradaSchema.safeParse({
        ...valido,
        cliente: { ...valido.cliente, ...cliente },
        endereco: { ...valido.endereco, ...endereco },
      }).success;
    expect(com({ cpf: '111.111.111-11' })).toBe(false);
    expect(com({}, { uf: 'XX' })).toBe(false);
    expect(com({ telefone: '98765-4321' })).toBe(false);
    expect(com({}, { cep: '0131010' })).toBe(false);
  });

  it('exige o total esperado, inteiro e não negativo', () => {
    for (const totalEsperadoCentavos of [undefined, -1, 10.5, '7990']) {
      expect(checkoutEntradaSchema.safeParse({ ...valido, totalEsperadoCentavos }).success).toBe(
        false,
      );
    }
  });

  it('verificação humana: opcional, texto de 1 a 2048 caracteres', () => {
    expect(checkoutEntradaSchema.safeParse(valido).success).toBe(true);
    const com = (verificacaoHumana: unknown) =>
      checkoutEntradaSchema.safeParse({ ...valido, verificacaoHumana }).success;
    expect(com('token-do-desafio')).toBe(true);
    expect(com('')).toBe(false);
    expect(com('x'.repeat(2049))).toBe(false);
    expect(com(123)).toBe(false);
  });

  it('conflito: cada motivo com os seus dados', () => {
    expect(checkoutConflitoSchema.safeParse({ motivo: 'carrinho_vazio' }).success).toBe(true);
    expect(checkoutConflitoSchema.safeParse({ motivo: 'sem_saldo' }).success).toBe(false);
    expect(checkoutConflitoSchema.safeParse({ motivo: 'total_alterado' }).success).toBe(false);
    expect(checkoutConflitoSchema.safeParse({ motivo: 'ja_finalizado' }).success).toBe(false);
    expect(
      checkoutConflitoSchema.safeParse({
        motivo: 'ja_finalizado',
        pedidoId: '0b9d6c7e-5f4a-4c3b-9a2d-1e0f9a8b7c6d',
      }).success,
    ).toBe(true);
  });

  it('não aceita preço, itens ou campos extras no corpo', () => {
    expect(checkoutEntradaSchema.safeParse({ ...valido, itens: [] }).success).toBe(false);
    expect(checkoutEntradaSchema.safeParse({ ...valido, totalCentavos: 1 }).success).toBe(false);
    expect(checkoutEntradaSchema.safeParse({ ...valido, metodoPagamento: 'boleto' }).success).toBe(
      false,
    );
  });
});
