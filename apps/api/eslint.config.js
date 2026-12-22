import { configBase } from '@ecommerce/config/eslint/base';
import { defineConfig } from 'eslint/config';

// Item 8 da suíte de isolamento: SQL cru só com aprovação. O driver "pg" fica restrito a
// src/infra/banco; sql.raw e definir a loja fora da transação são proibidos em todo src
// (uma exceção exige eslint-disable com justificativa, visível na revisão).
const sqlProibido = [
  {
    selector: "MemberExpression[object.name='sql'][property.name='raw']",
    message: 'sql.raw é SQL cru: exige aprovação na revisão.',
  },
  {
    selector: 'Literal[value=/set_config|app\\.tenant_id/i]',
    message: 'A loja só é definida em src/infra/banco/transacao.ts (BancoLoja/BancoPlataforma).',
  },
  {
    selector: 'TemplateElement[value.raw=/set_config|app\\.tenant_id/i]',
    message: 'A loja só é definida em src/infra/banco/transacao.ts (BancoLoja/BancoPlataforma).',
  },
  {
    selector: 'Literal[value=/\\bSET\\s+(SESSION\\s+)?app\\./i]',
    message:
      'SET app.* vale para a sessão inteira. A loja é definida por BancoLoja/BancoPlataforma.',
  },
  {
    selector: 'TemplateElement[value.raw=/\\bSET\\s+(SESSION\\s+)?app\\./i]',
    message:
      'SET app.* vale para a sessão inteira. A loja é definida por BancoLoja/BancoPlataforma.',
  },
];

// Saldo e movimentação mudam juntos, só no EstoqueService (revisão de segurança do catálogo):
// um UPDATE de saldo em outro lugar mudaria o estoque sem deixar movimentação.
const estoqueSoNoServico = {
  selector:
    'ImportSpecifier[imported.name=/^(estoqueSaldos|estoqueMovimentacoes|reservasEstoque)$/]',
  message:
    'Saldo, movimentações e reservas de estoque só em src/modules/catalogo/estoque.service.ts.',
};
// Também por acesso a membro (`import * as schema` e `schema.reservasEstoque`).
const estoqueSoNoServicoPorMembro = {
  selector:
    'MemberExpression[property.name=/^(estoqueSaldos|estoqueMovimentacoes|reservasEstoque)$/]',
  message: estoqueSoNoServico.message,
};

const semDriver = {
  name: 'pg',
  message: 'Acesso ao banco só por BancoLoja (ou BancoPlataforma no Master), em src/infra/banco.',
};
const semPool = {
  group: ['**/banco/pool-app*', '**/banco/transacao*'],
  message:
    'Consultas de loja só por BancoLoja (o pool e a transação crua ficam em src/infra/banco).',
};
const semLogin = {
  group: ['**/banco/credenciais-lojista*', '**/banco/pool-login*'],
  message:
    'O papel "login_lojista" (hashes de senha) é exclusivo do módulo src/modules/auth-lojista.',
};
const semSistema = {
  group: ['**/banco/pool-sistema*'],
  message:
    'O papel "sistema" só é usado em src/infra/banco (publicador do outbox e destinatários do lojista).',
};
const semDestinatarios = {
  group: ['**/banco/destinatarios-lojista*'],
  message: 'O e-mail de login do lojista só é lido para enviar mensagens (src/modules/emails).',
};
const semPlataforma = {
  group: ['**/infra/plataforma/*', '**/banco/pool-plataforma*'],
  message: 'O papel "plataforma" é exclusivo dos módulos do Master (src/modules/master-*).',
};

export default defineConfig(
  configBase(import.meta.dirname),
  {
    rules: {
      // Classes de módulo do NestJS são vazias por definição.
      '@typescript-eslint/no-extraneous-class': 'off',
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/**/tests/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [semDriver],
          patterns: [semPool, semPlataforma, semLogin, semSistema, semDestinatarios],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...sqlProibido,
        estoqueSoNoServico,
        estoqueSoNoServicoPorMembro,
      ],
    },
  },
  {
    // EstoqueService e a leitura do catálogo (só SELECT do saldo) usam as tabelas de estoque; a
    // semente grava dados de exemplo pelos papéis reais.
    files: [
      'src/modules/catalogo/estoque.service.ts',
      'src/modules/catalogo/catalogo.leitura.ts',
      'src/infra/banco/schema/**/*.ts',
      'src/infra/banco/semente/**/*.ts',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...sqlProibido],
    },
  },
  {
    // Master pode usar o papel "plataforma" (não o pool do app nem o driver).
    files: ['src/modules/master-*/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/**/tests/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [semDriver], patterns: [semPool, semLogin, semSistema, semDestinatarios] },
      ],
    },
  },
  {
    // Login do lojista: pode usar o papel "login_lojista" (não o pool do app nem o da plataforma).
    files: ['src/modules/auth-lojista/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/**/tests/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [semDriver], patterns: [semPool, semPlataforma, semSistema, semDestinatarios] },
      ],
    },
  },
  {
    // E-mails: podem ler o endereço de login do lojista, só pelo serviço que o papel "sistema" atende.
    files: ['src/modules/emails/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/**/tests/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [semDriver], patterns: [semPool, semPlataforma, semLogin, semSistema] },
      ],
    },
  },
  {
    // A auditoria grava dentro da transação recebida: só o TIPO `Transacao` (import type), nunca o
    // pool nem `executarTransacao`. A regra do typescript-eslint distingue import de tipo.
    files: ['src/infra/auditoria/auditoria.ts'],
    rules: {
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [semDriver],
          patterns: [
            { ...semPool, allowTypeImports: true },
            semPlataforma,
            semLogin,
            semSistema,
            semDestinatarios,
          ],
        },
      ],
    },
  },
  {
    // A saúde confere os pools, mas não usa o driver diretamente.
    files: ['src/modules/saude/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/**/tests/**'],
    rules: {
      'no-restricted-imports': ['error', { paths: [semDriver] }],
    },
  },
  {
    // Camada de banco e da plataforma: onde o driver e o pool da plataforma vivem.
    files: ['src/infra/banco/**/*.ts', 'src/infra/plataforma/**/*.ts'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    // Único lugar que define a loja na transação.
    files: ['src/infra/banco/transacao.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...sqlProibido.filter((r) => !/set_config\|app/.test(r.selector)),
      ],
    },
  },
);
