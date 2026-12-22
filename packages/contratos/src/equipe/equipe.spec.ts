import { describe, expect, it } from 'vitest';
import {
  confirmarAcaoEquipeEntradaSchema,
  criarPessoaEntradaSchema,
  gerarLinkEntradaSchema,
} from './equipe.js';

describe('equipe do Master', () => {
  it('normaliza o e-mail e exige o código do aplicativo', () => {
    const pessoa = { nome: ' Ana ', email: ' Ana@Exemplo.com ', papel: 'suporte' };
    expect(criarPessoaEntradaSchema.parse({ ...pessoa, codigo: '123456' })).toEqual({
      nome: 'Ana',
      email: 'ana@exemplo.com',
      papel: 'suporte',
      codigo: '123456',
    });
    expect(criarPessoaEntradaSchema.safeParse(pessoa).success).toBe(false);
  });

  it('código de recuperação não confirma ação', () => {
    expect(confirmarAcaoEquipeEntradaSchema.safeParse({ codigo: 'k3m9p-x2c7q' }).success).toBe(
      false,
    );
  });

  it('o link só refaz o segundo fator quando pedido', () => {
    expect(gerarLinkEntradaSchema.parse({ codigo: '123456' }).refazerSegundoFator).toBe(false);
  });
});
