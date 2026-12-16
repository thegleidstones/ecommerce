import { hash, verify } from '@node-rs/argon2';

/** argon2id com os parâmetros mínimos do OWASP (19 MiB, 2 iterações, 1 via). */
const OPCOES = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function gerarHashSenha(senha: string): Promise<string> {
  // O padrão da biblioteca é argon2id.
  return hash(senha, OPCOES);
}

/**
 * Hash de uma senha que ninguém conhece, para conferir quando o e-mail não existe: a resposta leva
 * o mesmo tempo e não revela quais e-mails têm conta.
 */
let hashFicticio: Promise<string> | undefined;

/** Confere a senha. Sem hash (usuário inexistente), confere contra o fictício e devolve false. */
export async function conferirSenha(hashGuardado: string | null, senha: string): Promise<boolean> {
  if (!hashGuardado) {
    hashFicticio ??= gerarHashSenha('senha-ficticia-para-tempo-constante');
    await verify(await hashFicticio, senha).catch(() => false);
    return false;
  }
  return verify(hashGuardado, senha).catch(() => false);
}
