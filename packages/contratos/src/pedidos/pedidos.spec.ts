import { describe, expect, it } from 'vitest';
import { checkoutEntradaSchema } from './checkout.js';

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

  it('não aceita preço, itens ou campos extras no corpo', () => {
    expect(checkoutEntradaSchema.safeParse({ ...valido, itens: [] }).success).toBe(false);
    expect(checkoutEntradaSchema.safeParse({ ...valido, totalCentavos: 1 }).success).toBe(false);
    expect(checkoutEntradaSchema.safeParse({ ...valido, metodoPagamento: 'boleto' }).success).toBe(
      false,
    );
  });
});
