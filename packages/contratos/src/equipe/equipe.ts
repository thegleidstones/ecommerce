import { z } from 'zod';
import { papelEquipeSchema } from '../acesso/acesso.js';
import { codigoTotpSchema, emailSchema, tokenLinkEquipeSchema } from '../auth/auth.js';

/**
 * Em que pé está o acesso da pessoa. `aguardando_senha`: só entra depois de usar um link (nunca
 * definiu a senha, ou o segundo fator foi refeito). `bloqueado`: códigos errados demais no dia; só
 * um link novo desbloqueia. Independe de `ativo`.
 */
export const acessoPessoaSchema = z.enum([
  'aguardando_senha',
  'aguardando_segundo_fator',
  'completo',
  'bloqueado',
]);
export type AcessoPessoa = z.infer<typeof acessoPessoaSchema>;

export const pessoaEquipeSchema = z.object({
  id: z.uuid(),
  nome: z.string(),
  email: z.string(),
  papel: papelEquipeSchema,
  ativo: z.boolean(),
  acesso: acessoPessoaSchema,
  /** Validade do link que ainda pode ser usado, se houver. */
  linkAbertoAte: z.iso.datetime().nullable(),
  criadaEm: z.iso.datetime(),
});
export type PessoaEquipe = z.infer<typeof pessoaEquipeSchema>;

/** GET /master/equipe */
export const listaEquipeRespostaSchema = z.object({ itens: z.array(pessoaEquipeSchema) });
export type ListaEquipeResposta = z.infer<typeof listaEquipeRespostaSchema>;

export const nomePessoaSchema = z.string().trim().min(2).max(120);

/** Toda ação sobre a equipe pede o código do aplicativo de quem age. Código recusado: 400 em `codigo`. */
const confirmacao = { codigo: codigoTotpSchema };

/** POST /master/equipe */
export const criarPessoaEntradaSchema = z.object({
  nome: nomePessoaSchema,
  email: emailSchema,
  papel: papelEquipeSchema,
  ...confirmacao,
});
export type CriarPessoaEntrada = z.infer<typeof criarPessoaEntradaSchema>;

/** POST /master/equipe/:id/papel */
export const mudarPapelEntradaSchema = z.object({ papel: papelEquipeSchema, ...confirmacao });
export type MudarPapelEntrada = z.infer<typeof mudarPapelEntradaSchema>;

/** POST /master/equipe/:id/desativar e /reativar */
export const confirmarAcaoEquipeEntradaSchema = z.object(confirmacao);
export type ConfirmarAcaoEquipeEntrada = z.infer<typeof confirmarAcaoEquipeEntradaSchema>;

/**
 * POST /master/equipe/:id/link. `refazerSegundoFator`: para quem perdeu o celular; apaga o
 * aplicativo e os códigos de recuperação, e a pessoa só entra depois de usar o link.
 */
export const gerarLinkEntradaSchema = z.object({
  refazerSegundoFator: z.boolean().default(false),
  ...confirmacao,
});
export type GerarLinkEntrada = z.infer<typeof gerarLinkEntradaSchema>;

/** O token aparece só nesta resposta. A tela monta o endereço, com ele depois do `#`. */
export const linkAcessoSchema = z.object({
  token: tokenLinkEquipeSchema,
  expiraEm: z.iso.datetime(),
});
export type LinkAcesso = z.infer<typeof linkAcessoSchema>;

/** Resposta de criar a pessoa e de gerar o link. */
export const pessoaComLinkRespostaSchema = z.object({
  pessoa: pessoaEquipeSchema,
  link: linkAcessoSchema,
});
export type PessoaComLinkResposta = z.infer<typeof pessoaComLinkRespostaSchema>;
