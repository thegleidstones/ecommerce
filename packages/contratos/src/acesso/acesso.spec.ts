import { describe, expect, it } from 'vitest';
import {
  equipePode,
  lojistaPode,
  papelEquipeSchema,
  papelLojistaSchema,
  PERMISSOES_POR_PAPEL_EQUIPE,
  PERMISSOES_POR_PAPEL_LOJISTA,
} from './acesso.js';

describe('papéis e permissões', () => {
  it('todo papel tem entrada no mapa de permissões', () => {
    expect(Object.keys(PERMISSOES_POR_PAPEL_EQUIPE).sort()).toEqual(
      [...papelEquipeSchema.options].sort(),
    );
    expect(Object.keys(PERMISSOES_POR_PAPEL_LOJISTA).sort()).toEqual(
      [...papelLojistaSchema.options].sort(),
    );
  });

  it('só o administrador cadastra e ativa lojas', () => {
    expect(equipePode('administrador', 'lojas.ativar')).toBe(true);
    expect(equipePode('suporte', 'lojas.ativar')).toBe(false);
    expect(equipePode('somente_leitura', 'lojas.cadastrar')).toBe(false);
  });

  it('operador não vê o histórico de auditoria', () => {
    expect(lojistaPode('dono', 'auditoria.ler')).toBe(true);
    expect(lojistaPode('operador', 'auditoria.ler')).toBe(false);
  });

  it('só administrador e financeiro veem o documento completo da loja', () => {
    const comPermissao = papelEquipeSchema.options.filter((papel) =>
      equipePode(papel, 'lojas.documento.ler'),
    );
    expect(comPermissao.sort()).toEqual(['administrador', 'financeiro']);
  });
});
