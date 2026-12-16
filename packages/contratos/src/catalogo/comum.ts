import { z } from 'zod';

/** Dinheiro sempre em centavos (inteiro). Teto de R$ 10 milhões cabe em `integer` no banco. */
export const centavosSchema = z.int().min(0).max(1_000_000_000);

/** Endereço amigável: letras minúsculas sem acento, números e hífen. */
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'Use letras minúsculas sem acento, números e hífen.',
  })
  .max(120);

/**
 * Gera o slug a partir de um texto ("Calça Jeans Básica" → "calca-jeans-basica").
 * Mesma função no painel (pré-visualização) e na API (gravação).
 */
export function gerarSlug(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '');
}

export const paginacaoConsultaSchema = z.object({
  pagina: z.coerce.number().int().min(1).default(1),
  porPagina: z.coerce.number().int().min(1).max(100).default(20),
});

export function listaPaginadaSchema<T extends z.ZodType>(item: T) {
  return z.object({
    itens: z.array(item),
    total: z.number().int().nonnegative(),
    pagina: z.number().int().min(1),
    porPagina: z.number().int().min(1),
  });
}
