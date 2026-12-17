/** Violação de chave estrangeira (23503), mesmo embrulhada pelo Drizzle. */
export function violouChaveEstrangeira(erro: unknown): boolean {
  const causa = (erro as { cause?: unknown } | null)?.cause ?? erro;
  return (causa as { code?: unknown } | null)?.code === '23503';
}

/** Violação de unicidade (23505) de uma restrição específica, mesmo embrulhada pelo Drizzle. */
export function violouUnicidade(erro: unknown, restricao: string): boolean {
  const causa = (erro as { cause?: unknown } | null)?.cause ?? erro;
  const pgErro = causa as { code?: unknown; constraint?: unknown } | null;
  return pgErro?.code === '23505' && pgErro.constraint === restricao;
}
