/** Violação de unicidade (23505) de uma restrição específica, mesmo embrulhada pelo Drizzle. */
export function violouUnicidade(erro: unknown, restricao: string): boolean {
  const causa = (erro as { cause?: unknown } | null)?.cause ?? erro;
  const pgErro = causa as { code?: unknown; constraint?: unknown } | null;
  return pgErro?.code === '23505' && pgErro.constraint === restricao;
}
