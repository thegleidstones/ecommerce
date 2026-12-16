import { z } from 'zod';

/*
 * Filas BullMQ. Exceção registrada (decisão 0004) à regra "toda chave de Redis carrega a loja":
 * as chaves da fila (`<prefixo>:imagens:*`) são da plataforma, não de uma loja. A loja vai
 * obrigatoriamente nos dados de cada job (dadosJobDaLojaSchema) e o job roda em executarJobDaLoja,
 * que relê tudo sob RLS. Os dados levam só ids, nunca caminhos nem URLs.
 */

export const FILA_IMAGENS = Symbol('FILA_IMAGENS');
export const NOME_FILA_IMAGENS = 'imagens';

export const dadosJobImagemSchema = z.object({
  tenantId: z.uuid(),
  imagemId: z.uuid(),
  versao: z.int().min(1),
});
export type DadosJobImagem = z.infer<typeof dadosJobImagemSchema>;

export type TipoJobImagem = 'processar' | 'expirar' | 'apagar';

/**
 * Id determinístico (o BullMQ não aceita ":" em ids próprios). A versão entra no id: trocar a
 * imagem gera um job novo, e repetir a mesma confirmação não duplica.
 */
export function idJobImagem(tipo: TipoJobImagem, dados: DadosJobImagem): string {
  return `${tipo}_${dados.tenantId}_${dados.imagemId}_v${dados.versao}`;
}
