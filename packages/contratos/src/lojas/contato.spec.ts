import { describe, expect, it } from 'vitest';
import { contatoLojaSchema } from './contato.js';

describe('contatoLojaSchema', () => {
  it('normaliza o e-mail e aceita null (sem contato)', () => {
    expect(contatoLojaSchema.parse({ email: ' Contato@Aurora.Exemplo ' })).toEqual({
      email: 'contato@aurora.exemplo',
    });
    expect(contatoLojaSchema.parse({ email: null })).toEqual({ email: null });
  });

  it.each([
    ['vazio', { email: '' }],
    ['sem domínio', { email: 'contato@' }],
    ['com nome', { email: 'Loja <contato@aurora.exemplo>' }],
    ['dois endereços', { email: 'a@aurora.exemplo,b@aurora.exemplo' }],
    ['quebra de linha', { email: 'a@aurora.exemplo\r\nBcc: b@aurora.exemplo' }],
    ['longo demais', { email: `${'a'.repeat(250)}@x.com` }],
    ['sem o campo', {}],
    ['campo a mais', { email: null, nome: 'Aurora' }],
  ])('recusa: %s', (_caso, valor) => {
    expect(contatoLojaSchema.safeParse(valor).success).toBe(false);
  });
});
