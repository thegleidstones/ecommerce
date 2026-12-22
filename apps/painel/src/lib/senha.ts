import { senhaSchema, tokenRedefinicaoSchema } from '@ecommerce/contratos';
import { z } from 'zod';

/** Senha nova com confirmação. As regras da senha são as do contrato. */
export const senhaNovaSchema = z
  .object({ senha: senhaSchema, confirmacao: z.string() })
  .refine((valores) => valores.senha === valores.confirmacao, {
    path: ['confirmacao'],
    message: 'As senhas não são iguais.',
  });
export type SenhaNova = z.infer<typeof senhaNovaSchema>;

/** Token do link do e-mail (`#convite=...`); null se falta ou não tem o formato certo. */
export function lerTokenDoLink(fragmento: string, parametro: string): string | null {
  const valor = new URLSearchParams(fragmento.replace(/^#/, '')).get(parametro);
  return tokenRedefinicaoSchema.safeParse(valor).data ?? null;
}

/** Vão na URL de /entrar depois de criar ou redefinir a senha, para mostrar o aviso. */
export const CONSULTA_SENHA_CRIADA = '?senha=criada';
export const CONSULTA_SENHA_REDEFINIDA = '?senha=redefinida';

export const AVISOS_DE_SENHA: ReadonlyMap<string, string> = new Map([
  [CONSULTA_SENHA_CRIADA, 'Senha criada. Entre com o seu e-mail e a senha nova.'],
  [CONSULTA_SENHA_REDEFINIDA, 'Senha alterada. Entre com o seu e-mail e a senha nova.'],
]);
