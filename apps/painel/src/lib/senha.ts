import { senhaSchema, tokenConviteSchema } from '@ecommerce/contratos';
import { z } from 'zod';

/** Senha nova com confirmação. As regras da senha são as do contrato. */
export const senhaNovaSchema = z
  .object({ senha: senhaSchema, confirmacao: z.string() })
  .refine((valores) => valores.senha === valores.confirmacao, {
    path: ['confirmacao'],
    message: 'As senhas não são iguais.',
  });
export type SenhaNova = z.infer<typeof senhaNovaSchema>;

/** Token do link do convite (`#convite=...`); null se falta ou não tem o formato certo. */
export function lerConvite(fragmento: string): string | null {
  const valor = new URLSearchParams(fragmento.replace(/^#/, '')).get('convite');
  return tokenConviteSchema.safeParse(valor).data ?? null;
}

/** Vai na URL de /entrar depois de criar a senha, para mostrar o aviso. */
export const CONSULTA_SENHA_CRIADA = '?senha=criada';
