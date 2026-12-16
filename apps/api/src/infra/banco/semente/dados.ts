/**
 * Dados de exemplo (desenvolvimento e testes). Ids fixos para os testes de isolamento
 * saberem o que é da loja A (Aurora) e o que é da loja B (Brisa).
 */
export const SEMENTE = {
  /**
   * Senha de todos os usuários de exemplo (lojistas e equipe). A semente recusa produção e
   * qualquer banco fora do compose local ou dos testes.
   */
  senha: 'desenvolvimento-local',
  lojas: {
    aurora: {
      id: '0a000000-0000-4000-8000-00000000000a',
      nome: 'Aurora Modas',
      subdominio: 'aurora',
      documento: '11222333000181',
    },
    brisa: {
      id: '0b000000-0000-4000-8000-00000000000b',
      nome: 'Brisa Acessórios',
      subdominio: 'brisa',
      documento: '11444777000161',
    },
  },
  lojistas: {
    donoAurora: {
      id: 'a1000000-0000-4000-8000-0000000000a1',
      nome: 'Ana Aurora',
      email: 'ana@aurora.exemplo',
      loja: 'aurora',
      papel: 'dono',
    },
    operadorAurora: {
      id: 'a2000000-0000-4000-8000-0000000000a2',
      nome: 'Otávio Aurora',
      email: 'otavio@aurora.exemplo',
      loja: 'aurora',
      papel: 'operador',
    },
    donoBrisa: {
      id: 'b1000000-0000-4000-8000-0000000000b1',
      nome: 'Bruna Brisa',
      email: 'bruna@brisa.exemplo',
      loja: 'brisa',
      papel: 'dono',
    },
    operadorBrisa: {
      id: 'b2000000-0000-4000-8000-0000000000b2',
      nome: 'Bento Brisa',
      email: 'bento@brisa.exemplo',
      loja: 'brisa',
      papel: 'operador',
    },
  },
  equipe: {
    administrador: {
      id: 'e1000000-0000-4000-8000-0000000000e1',
      nome: 'Eva Administradora',
      email: 'eva@plataforma.exemplo',
      papel: 'administrador',
      ativo: true,
    },
    suporte: {
      id: 'e2000000-0000-4000-8000-0000000000e2',
      nome: 'Sérgio Suporte',
      email: 'sergio@plataforma.exemplo',
      papel: 'suporte',
      ativo: true,
    },
    financeiro: {
      id: 'e3000000-0000-4000-8000-0000000000e3',
      nome: 'Fábia Financeiro',
      email: 'fabia@plataforma.exemplo',
      papel: 'financeiro',
      ativo: true,
    },
    somenteLeitura: {
      id: 'e4000000-0000-4000-8000-0000000000e4',
      nome: 'Léo Leitura',
      email: 'leo@plataforma.exemplo',
      papel: 'somente_leitura',
      ativo: true,
    },
    administradorInativo: {
      id: 'e5000000-0000-4000-8000-0000000000e5',
      nome: 'Ivo Inativo',
      email: 'ivo@plataforma.exemplo',
      papel: 'administrador',
      ativo: false,
    },
  },
} as const;

export type ChaveLoja = keyof typeof SEMENTE.lojas;
