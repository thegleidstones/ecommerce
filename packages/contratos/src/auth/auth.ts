import { z } from 'zod';
import { papelEquipeSchema, papelLojistaSchema, permissoesEquipe } from '../acesso/acesso.js';
import { statusLojaSchema } from '../lojas/lojas.js';

/** E-mail de login: sem espaços nas pontas e sempre minúsculo (o banco guarda assim). */
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

/**
 * Senhas mais comuns (vazamentos públicos, em português e inglês) com 12 caracteres ou mais.
 * Não é a única defesa: o limite de tentativas protege contra o resto.
 */
const SENHAS_COMUNS = new Set([
  '123456789012',
  '1234567890123',
  '12345678910111',
  'qwertyuiop12',
  'qwertyuiopas',
  'senhasenha12',
  'senha1234567',
  'senha123456789',
  'minhasenha123',
  'password1234',
  'passwordpassword',
  'iloveyou1234',
  'aaaaaaaaaaaa',
  '111111111111',
  '000000000000',
  'abcdefghijkl',
  'abc123abc123',
  'brasil123456',
  'mudar1234567',
  'trocar123456',
  'administrador',
  'admin1234567',
  'lojavirtual1',
  'ecommerce123',
]);

/** Política de senha nova (definição e troca). No login, qualquer texto é conferido. */
export const senhaSchema = z
  .string()
  .min(12, { message: 'Use pelo menos 12 caracteres.' })
  .max(128, { message: 'Use no máximo 128 caracteres.' })
  .refine((valor) => !SENHAS_COMUNS.has(valor.toLowerCase()), {
    message: 'Esta senha é muito comum. Escolha outra.',
  })
  .refine((valor) => new Set(valor).size >= 5, {
    message: 'Use uma senha com mais variedade de caracteres.',
  });

/** POST /painel/auth/entrar e POST /master/auth/entrar */
export const entrarEntradaSchema = z.object({
  email: emailSchema,
  senha: z.string().min(1).max(128),
});
export type EntrarEntrada = z.infer<typeof entrarEntradaSchema>;

/**
 * Próximo passo depois da senha. O lojista recebe sempre "concluido". A equipe precisa do segundo
 * fator; quem ainda não cadastrou o TOTP é levado ao cadastro (obrigatório).
 */
export const etapaEntradaSchema = z.enum(['concluido', 'segundo_fator', 'cadastrar_segundo_fator']);
export type EtapaEntrada = z.infer<typeof etapaEntradaSchema>;

export const entrarRespostaSchema = z.object({ etapa: etapaEntradaSchema });
export type EntrarResposta = z.infer<typeof entrarRespostaSchema>;

/** Código de 6 dígitos do aplicativo autenticador. */
export const codigoTotpSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, { message: 'Informe os 6 dígitos do aplicativo.' });

/** Código de recuperação: 10 letras e números em dois grupos (ex.: k3m9p-x2c7q). */
export const codigoRecuperacaoSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]{5}-[a-z0-9]{5}$/, { message: 'Código de recuperação inválido.' });

/** POST /master/auth/segundo-fator: código do aplicativo ou um código de recuperação. */
export const segundoFatorEntradaSchema = z.object({
  codigo: z.union([codigoTotpSchema, codigoRecuperacaoSchema]),
});
export type SegundoFatorEntrada = z.infer<typeof segundoFatorEntradaSchema>;

/**
 * POST /master/auth/segundo-fator/cadastro: dados para o aplicativo autenticador. O QR é gerado
 * no navegador a partir da URI; o segredo aparece para digitação manual.
 */
export const cadastroTotpRespostaSchema = z.object({
  uriOtpauth: z.string().startsWith('otpauth://totp/'),
  segredo: z.string().regex(/^[A-Z2-7]+$/),
});
export type CadastroTotpResposta = z.infer<typeof cadastroTotpRespostaSchema>;

/** POST /master/auth/segundo-fator/confirmar */
export const confirmarTotpEntradaSchema = z.object({ codigo: codigoTotpSchema });
export type ConfirmarTotpEntrada = z.infer<typeof confirmarTotpEntradaSchema>;

/** POST /master/auth/codigos-recuperacao: troca todos os códigos. Só com o código do aplicativo. */
export const gerarCodigosEntradaSchema = z.object({ codigo: codigoTotpSchema });
export type GerarCodigosEntrada = z.infer<typeof gerarCodigosEntradaSchema>;

export const QUANTIDADE_CODIGOS_RECUPERACAO = 10;

/** Resposta da confirmação: os códigos de recuperação aparecem só esta vez. */
export const codigosRecuperacaoRespostaSchema = z.object({
  codigos: z.array(codigoRecuperacaoSchema).length(QUANTIDADE_CODIGOS_RECUPERACAO),
});
export type CodigosRecuperacaoResposta = z.infer<typeof codigosRecuperacaoRespostaSchema>;

/** GET /painel/auth/sessao: quem está no painel e as lojas a que tem acesso. */
export const sessaoLojistaRespostaSchema = z.object({
  usuario: z.object({ id: z.uuid(), nome: z.string(), email: z.string() }),
  lojas: z.array(
    z.object({
      id: z.uuid(),
      nome: z.string(),
      subdominio: z.string(),
      papel: papelLojistaSchema,
      status: statusLojaSchema,
    }),
  ),
});
export type SessaoLojistaResposta = z.infer<typeof sessaoLojistaRespostaSchema>;

/** GET /master/auth/sessao: quem está no Master e o que pode fazer (para montar o menu). */
export const sessaoEquipeRespostaSchema = z.object({
  usuario: z.object({
    id: z.uuid(),
    nome: z.string(),
    email: z.string(),
    papel: papelEquipeSchema,
  }),
  permissoes: z.array(z.enum(permissoesEquipe)),
});
export type SessaoEquipeResposta = z.infer<typeof sessaoEquipeRespostaSchema>;

/** Token de um link de senha: 32 bytes em base64url (43 caracteres). */
const tokenDeLink = (message: string) => z.string().regex(/^[A-Za-z0-9_-]{43}$/, { message });

export const tokenConviteSchema = tokenDeLink('Convite inválido.');
export const tokenRedefinicaoSchema = tokenDeLink('Link inválido.');

/** POST /painel/auth/definir-senha: primeira senha do dono, pelo link do convite. */
export const definirSenhaEntradaSchema = z.object({
  convite: tokenConviteSchema,
  senha: senhaSchema,
});
export type DefinirSenhaEntrada = z.infer<typeof definirSenhaEntradaSchema>;

/** POST /painel/auth/esqueci-senha: responde 204 com ou sem conta. */
export const pedirRedefinicaoEntradaSchema = z.object({ email: emailSchema });
export type PedirRedefinicaoEntrada = z.infer<typeof pedirRedefinicaoEntradaSchema>;

/** POST /painel/auth/redefinir-senha: senha nova pelo link do e-mail. */
export const redefinirSenhaEntradaSchema = z.object({
  token: tokenRedefinicaoSchema,
  senha: senhaSchema,
});
export type RedefinirSenhaEntrada = z.infer<typeof redefinirSenhaEntradaSchema>;

/** POST /painel/auth/trocar-senha e POST /master/auth/trocar-senha: quem já entrou troca a própria senha. */
export const trocarSenhaEntradaSchema = z
  .object({ senhaAtual: z.string().min(1).max(128), senhaNova: senhaSchema })
  .refine((valores) => valores.senhaNova !== valores.senhaAtual, {
    path: ['senhaNova'],
    message: 'Use uma senha diferente da atual.',
  });
export type TrocarSenhaEntrada = z.infer<typeof trocarSenhaEntradaSchema>;

export const tokenLinkEquipeSchema = tokenDeLink('Link inválido.');

/** POST /master/auth/definir-senha: senha pelo link que o administrador entregou. */
export const definirSenhaEquipeEntradaSchema = z.object({
  token: tokenLinkEquipeSchema,
  senha: senhaSchema,
});
export type DefinirSenhaEquipeEntrada = z.infer<typeof definirSenhaEquipeEntradaSchema>;
