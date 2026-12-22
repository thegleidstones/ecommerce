import { describe, expect, it } from 'vitest';
import {
  equipePode,
  lojistaPode,
  papelEquipeSchema,
  papelLojistaSchema,
  PERMISSOES_ACESSO_ASSISTIDO,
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

  it('só o administrador suspende e reativa lojas', () => {
    const comPermissao = papelEquipeSchema.options.filter((papel) =>
      equipePode(papel, 'lojas.suspender'),
    );
    expect(comPermissao).toEqual(['administrador']);
  });

  it('só o administrador vê e altera a equipe', () => {
    const comPermissao = papelEquipeSchema.options.filter((papel) =>
      equipePode(papel, 'equipe.gerir'),
    );
    expect(comPermissao).toEqual(['administrador']);
  });

  it('administrador e suporte reenviam eventos; só o administrador descarta', () => {
    const quemPode = (permissao: 'eventos.reenviar' | 'eventos.descartar') =>
      papelEquipeSchema.options.filter((papel) => equipePode(papel, permissao));
    expect(quemPode('eventos.reenviar')).toEqual(['administrador', 'suporte']);
    expect(quemPode('eventos.descartar')).toEqual(['administrador']);
  });

  it('administrador e suporte usam o acesso assistido', () => {
    const comPermissao = papelEquipeSchema.options.filter((papel) =>
      equipePode(papel, 'lojas.acessar'),
    );
    expect(comPermissao).toEqual(['administrador', 'suporte']);
  });

  it('no acesso assistido, só os avisos pessoais do dono ficam de fora', () => {
    const fora = PERMISSOES_POR_PAPEL_LOJISTA.dono.filter(
      (permissao) => !PERMISSOES_ACESSO_ASSISTIDO.includes(permissao),
    );
    expect(fora).toEqual(['avisos.receber']);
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

  it('somente leitura vê o catálogo, mas não edita nem ajusta estoque', () => {
    expect(lojistaPode('somente_leitura', 'catalogo.ler')).toBe(true);
    expect(lojistaPode('somente_leitura', 'catalogo.editar')).toBe(false);
    expect(lojistaPode('somente_leitura', 'estoque.ajustar')).toBe(false);
    expect(lojistaPode('operador', 'estoque.ajustar')).toBe(true);
  });

  it('todos os papéis da loja leem os pedidos (o operador precisa do endereço)', () => {
    for (const papel of papelLojistaSchema.options) {
      expect(lojistaPode(papel, 'pedidos.ler')).toBe(true);
    }
  });
});

describe('envios', () => {
  it('dono e gerente gerem a etiqueta; operador e somente leitura só veem', () => {
    const comPermissao = papelLojistaSchema.options.filter((papel) =>
      lojistaPode(papel, 'envios.gerir'),
    );
    expect(comPermissao).toEqual(['dono', 'gerente']);
  });
});

describe('cancelar pedido pago', () => {
  it('dono e gerente cancelam; operador e somente leitura não', () => {
    const comPermissao = papelLojistaSchema.options.filter((papel) =>
      lojistaPode(papel, 'pedidos.cancelar'),
    );
    expect(comPermissao).toEqual(['dono', 'gerente']);
  });
});

describe('dados da loja', () => {
  it('dono e gerente alteram o contato; os outros papéis só leem', () => {
    const comPermissao = papelLojistaSchema.options.filter((papel) =>
      lojistaPode(papel, 'loja.editar'),
    );
    expect(comPermissao).toEqual(['dono', 'gerente']);
  });
});

describe('avisos por e-mail', () => {
  it('dono e gerente recebem; operador e somente leitura não', () => {
    const comPermissao = papelLojistaSchema.options.filter((papel) =>
      lojistaPode(papel, 'avisos.receber'),
    );
    expect(comPermissao).toEqual(['dono', 'gerente']);
  });
});

describe('integrações', () => {
  it('só o dono gere as integrações (define para onde vai o dinheiro)', () => {
    const comPermissao = papelLojistaSchema.options.filter((papel) =>
      lojistaPode(papel, 'integracoes.gerir'),
    );
    expect(comPermissao).toEqual(['dono']);
  });
});

describe('estorno', () => {
  it('só o dono devolve o dinheiro de um pagamento divergente', () => {
    const comPermissao = papelLojistaSchema.options.filter((papel) =>
      lojistaPode(papel, 'pagamentos.estornar'),
    );
    expect(comPermissao).toEqual(['dono']);
  });
});
