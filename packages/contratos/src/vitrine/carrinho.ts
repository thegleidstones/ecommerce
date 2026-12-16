import { z } from 'zod';
import { imagemLojaRespostaSchema } from '../catalogo/imagens.js';
import { produtoLojaRespostaSchema } from '../catalogo/produtos.js';
import { variacaoLojaRespostaSchema } from '../catalogo/variacoes.js';

/*
 * Carrinho da vitrine (etapa 4a, fatia 5). Fica no Redis da API por 7 dias, guardando só a
 * variação, a quantidade e o preço visto ao adicionar (referência para o aviso de preço alterado).
 * Preço, nome e disponibilidade são relidos do banco a cada leitura. Sem reserva de estoque: ela
 * acontece só no checkout (4b).
 */

export const MAX_LINHAS_CARRINHO = 50;
export const MAX_UNIDADES_LINHA = 20;
/** Validade do carrinho, renovada a cada leitura e escrita. */
export const VALIDADE_CARRINHO_S = 7 * 24 * 60 * 60;

/** Token aleatório de 32 bytes em base64url (43 caracteres), gerado pela loja. */
export const tokenCarrinhoSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Token inválido.');

const quantidadeSchema = z.int().min(1).max(MAX_UNIDADES_LINHA);

/** POST /vitrine/carrinho/itens. Soma à quantidade da linha, se já existir (até o teto). */
export const adicionarItemCarrinhoSchema = z.strictObject({
  variacaoId: z.uuid(),
  quantidade: quantidadeSchema.default(1),
});
export type AdicionarItemCarrinho = z.infer<typeof adicionarItemCarrinhoSchema>;

/** PATCH /vitrine/carrinho/itens/:variacaoId. Quantidade final da linha. */
export const alterarItemCarrinhoSchema = z.strictObject({ quantidade: quantidadeSchema });
export type AlterarItemCarrinho = z.infer<typeof alterarItemCarrinhoSchema>;

export const AVISOS_ITEM_CARRINHO = ['indisponivel', 'preco_alterado'] as const;
export const avisoItemCarrinhoSchema = z.enum(AVISOS_ITEM_CARRINHO);
export type AvisoItemCarrinho = z.infer<typeof avisoItemCarrinhoSchema>;

export const itemCarrinhoSchema = variacaoLojaRespostaSchema
  .pick({ precoCentavos: true, precoPromocionalCentavos: true, valores: true })
  .extend({
    variacaoId: z.uuid(),
    produto: produtoLojaRespostaSchema.pick({ id: true, nome: true, slug: true }),
    imagem: imagemLojaRespostaSchema.nullable(),
    quantidade: quantidadeSchema,
    /** Há saldo para a quantidade pedida. Nunca o saldo em si. */
    disponivel: z.boolean(),
    avisos: z.array(avisoItemCarrinhoSchema),
  });
export type ItemCarrinho = z.infer<typeof itemCarrinhoSchema>;

/** Resposta de todas as rotas do carrinho. */
export const carrinhoVitrineSchema = z.object({
  itens: z.array(itemCarrinhoSchema).max(MAX_LINHAS_CARRINHO),
  /** Soma dos itens disponíveis, pelo preço de agora. */
  subtotalCentavos: z.int().min(0),
  /** Unidades de todos os itens. */
  totalUnidades: z.int().min(0),
});
export type CarrinhoVitrine = z.infer<typeof carrinhoVitrineSchema>;

export const CARRINHO_VAZIO: CarrinhoVitrine = { itens: [], subtotalCentavos: 0, totalUnidades: 0 };
