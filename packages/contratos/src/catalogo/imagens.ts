import { z } from 'zod';

export const TIPOS_IMAGEM = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const TAMANHO_MAXIMO_IMAGEM_BYTES = 15 * 1024 * 1024;
/** Larguras máximas geradas pelo worker, em WebP, mantendo a proporção. */
export const LARGURAS_IMAGEM = [320, 800, 1600] as const;
export type LarguraImagem = (typeof LARGURAS_IMAGEM)[number];

export const tipoImagemSchema = z.enum(TIPOS_IMAGEM);

/** POST /painel/produtos/:id/imagens/envio: pede o POST assinado para enviar direto ao R2. */
export const solicitarEnvioImagemEntradaSchema = z.object({
  tipo: tipoImagemSchema,
  tamanhoBytes: z.int().min(1).max(TAMANHO_MAXIMO_IMAGEM_BYTES, {
    message: 'A imagem pode ter até 15 MB.',
  }),
  /** Liga a imagem a uma cor (valor de opção). */
  opcaoValorId: z.uuid().nullable().optional(),
  textoAlternativo: z.string().trim().max(200).nullable().optional(),
});
export type SolicitarEnvioImagemEntrada = z.infer<typeof solicitarEnvioImagemEntradaSchema>;

/**
 * O navegador faz um PUT do arquivo em `url` com exatamente estes `cabecalhos` (Content-Type e
 * Content-Length entram na assinatura). PUT assinado, e não POST com política, porque o R2 não
 * aceita POST de formulário. A URL é um segredo de curta duração: não registrar em log.
 */
export const envioImagemRespostaSchema = z.object({
  imagemId: z.uuid(),
  metodo: z.literal('PUT'),
  url: z.url(),
  cabecalhos: z.record(z.string(), z.string()),
  expiraEm: z.iso.datetime(),
});
export type EnvioImagemResposta = z.infer<typeof envioImagemRespostaSchema>;

export const statusImagemSchema = z.enum(['enviando', 'processando', 'pronta', 'falhou']);
export type StatusImagem = z.infer<typeof statusImagemSchema>;

export const versaoImagemSchema = z.object({
  largura: z.int(),
  url: z.url(),
});

export const imagemRespostaSchema = z.object({
  id: z.uuid(),
  status: statusImagemSchema,
  ordem: z.int(),
  textoAlternativo: z.string().nullable(),
  opcaoValorId: z.uuid().nullable(),
  /** Vazio até o worker terminar. Da menor para a maior. */
  versoes: z.array(versaoImagemSchema),
});
export type ImagemResposta = z.infer<typeof imagemRespostaSchema>;

/** Na loja: só imagens prontas, sem status (lista de campos permitidos, não de proibidos). */
export const imagemLojaRespostaSchema = imagemRespostaSchema.pick({
  id: true,
  ordem: true,
  textoAlternativo: true,
  opcaoValorId: true,
  versoes: true,
});
export type ImagemLojaResposta = z.infer<typeof imagemLojaRespostaSchema>;

export const atualizarImagemEntradaSchema = z
  .object({
    ordem: z.int().min(0).max(1000),
    textoAlternativo: z.string().trim().max(200).nullable(),
    opcaoValorId: z.uuid().nullable(),
  })
  .partial();
export type AtualizarImagemEntrada = z.infer<typeof atualizarImagemEntradaSchema>;

/** `srcset` pronto para o front, a partir das versões. */
export function srcsetDaImagem(imagem: Pick<ImagemResposta, 'versoes'>): string {
  return imagem.versoes.map((v) => `${v.url} ${v.largura}w`).join(', ');
}
