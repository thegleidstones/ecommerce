import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';
import { usuariosEquipe } from './usuarios-equipe.js';
import { usuariosLojista } from './usuarios-lojista.js';

const momento = (nome: string) => timestamp(nome, { withTimezone: true, mode: 'date' });

/**
 * Senha do lojista (argon2id). Global. Nem o "app" nem o "plataforma" leem o hash: o login usa as
 * funções SECURITY DEFINER executáveis só pelo papel "login_lojista".
 */
export const credenciaisLojista = pgTable('credenciais_lojista', {
  usuarioId: uuid('usuario_id')
    .primaryKey()
    .references(() => usuariosLojista.id),
  hashSenha: text('hash_senha').notNull(),
  ...marcasDeTempo,
});

/**
 * Convite para o dono definir a primeira senha. Só o hash (SHA-256) do token é guardado. No máximo
 * um convite aberto por usuário em cada loja (o primeiro usado define a senha; os demais
 * passam a ser recusados, porque a senha nunca é sobrescrita); o consumo é atômico (UPDATE ... WHERE usado_em IS NULL).
 */
export const convitesLojista = pgTable(
  'convites_lojista',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    usuarioId: uuid('usuario_id')
      .notNull()
      .references(() => usuariosLojista.id),
    tokenHash: text('token_hash').notNull(),
    expiraEm: momento('expira_em').notNull(),
    usadoEm: momento('usado_em'),
    revogadoEm: momento('revogado_em'),
    criadoPor: uuid('criado_por').references(() => usuariosEquipe.id),
    criadoEm: momento('criado_em').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('convites_lojista_token_hash_key').on(t.tokenHash),
    uniqueIndex('convites_lojista_aberto_key')
      .on(t.tenantId, t.usuarioId)
      .where(sql`${t.usadoEm} is null and ${t.revogadoEm} is null`),
    index('convites_lojista_tenant_idx').on(t.tenantId),
  ],
);

/**
 * Links para redefinir a senha do lojista (etapa 6, fatia 3b). Global: a senha é do usuário, não de
 * uma loja. Só o hash (SHA-256) do token é guardado. Vale 1 hora; usar um, ou trocar a senha, revoga
 * os outros. Nenhum papel da aplicação acessa a tabela: só as funções SECURITY DEFINER.
 */
export const redefinicoesSenha = pgTable(
  'redefinicoes_senha',
  {
    id: uuid('id').primaryKey(),
    usuarioId: uuid('usuario_id')
      .notNull()
      .references(() => usuariosLojista.id),
    tokenHash: text('token_hash').notNull(),
    expiraEm: momento('expira_em').notNull(),
    usadoEm: momento('usado_em'),
    revogadoEm: momento('revogado_em'),
    criadoEm: momento('criado_em').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('redefinicoes_senha_token_hash_key').on(t.tokenHash),
    index('redefinicoes_senha_usuario_idx').on(t.usuarioId, t.criadoEm),
  ],
);

/**
 * Senha e segundo fator da equipe. Só o papel "plataforma". O segredo do TOTP fica cifrado
 * (CofreSegredos); totp_ultimo_passo impede reusar o mesmo código. O primeiro cadastro do TOTP só
 * é aceito com cadastro_2fa_liberado (definido pelo uso do link de acesso ou pela semente).
 */
export const credenciaisEquipe = pgTable('credenciais_equipe', {
  usuarioId: uuid('usuario_id')
    .primaryKey()
    .references(() => usuariosEquipe.id),
  hashSenha: text('hash_senha').notNull(),
  totpCifrado: text('totp_cifrado'),
  totpAtivadoEm: momento('totp_ativado_em'),
  totpUltimoPasso: bigint('totp_ultimo_passo', { mode: 'number' }),
  cadastro2faLiberado: boolean('cadastro_2fa_liberado').notNull().default(false),
  /** Códigos errados demais no dia: a pessoa só volta a entrar depois de usar um link novo. */
  segundoFatorBloqueadoEm: momento('segundo_fator_bloqueado_em'),
  ...marcasDeTempo,
});

/**
 * Links para a equipe definir a senha (etapa 7, fatia 3). Token aleatório: só o hash (SHA-256) é
 * guardado. Uso único, 24 h, no máximo um aberto por pessoa. `criado_por` é nulo no comando do
 * primeiro administrador. Só o papel "plataforma".
 */
export const linksAcessoEquipe = pgTable(
  'links_acesso_equipe',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    usuarioId: uuid('usuario_id')
      .notNull()
      .references(() => usuariosEquipe.id),
    tokenHash: text('token_hash').notNull(),
    expiraEm: momento('expira_em').notNull(),
    usadoEm: momento('usado_em'),
    revogadoEm: momento('revogado_em'),
    criadoPor: uuid('criado_por').references(() => usuariosEquipe.id),
    criadoEm: momento('criado_em').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('links_acesso_equipe_token_hash_key').on(t.tokenHash),
    uniqueIndex('links_acesso_equipe_aberto_key')
      .on(t.usuarioId)
      .where(sql`${t.usadoEm} is null and ${t.revogadoEm} is null`),
  ],
);

/** Códigos de recuperação do 2FA da equipe (HMAC do código). Uso único. */
export const codigosRecuperacaoEquipe = pgTable(
  'codigos_recuperacao_equipe',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    usuarioId: uuid('usuario_id')
      .notNull()
      .references(() => usuariosEquipe.id),
    hash: text('hash').notNull(),
    usadoEm: momento('usado_em'),
    criadoEm: momento('criado_em').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('codigos_recuperacao_equipe_usuario_hash_key').on(t.usuarioId, t.hash)],
);
