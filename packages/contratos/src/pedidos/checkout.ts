import { z } from 'zod';
import { cpfSchema } from '../lojas/lojas.js';
import { metodoPagamentoSchema } from './pedidos.js';

/*
 * Checkout rápido, sem conta (etapa 4b). Os itens vêm do carrinho e os preços são relidos do banco:
 * nada de preço ou quantidade no corpo. A chave de idempotência vai no cabeçalho
 * `Idempotency-Key`, uma por tentativa da página de checkout.
 */

export const CABECALHO_IDEMPOTENCIA = 'idempotency-key';
export const chaveIdempotenciaSchema = z.uuid();

export const UFS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const; // prettier-ignore
export const ufSchema = z.enum(UFS);
export type Uf = z.infer<typeof ufSchema>;

const soDigitos = (valor: string) => valor.replace(/\D/g, '');

/** CEP com ou sem hífen. Sai com os 8 dígitos. */
export const cepSchema = z
  .string()
  .transform(soDigitos)
  .pipe(z.string().regex(/^\d{8}$/, 'CEP inválido.'));

/** Telefone com DDD (fixo ou celular), com ou sem pontuação. Sai só com os dígitos. */
export const telefoneSchema = z
  .string()
  .transform(soDigitos)
  .pipe(z.string().regex(/^[1-9]{2}\d{8,9}$/, 'Telefone inválido.'));

const texto = (max: number) => z.string().trim().min(1).max(max);

export const enderecoEntregaSchema = z.strictObject({
  cep: cepSchema,
  logradouro: texto(200),
  numero: texto(20),
  complemento: z.string().trim().max(100).optional(),
  bairro: texto(100),
  cidade: texto(100),
  uf: ufSchema,
});
export type EnderecoEntrega = z.infer<typeof enderecoEntregaSchema>;

export const clienteCheckoutSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  nome: z.string().trim().min(2).max(120),
  cpf: cpfSchema,
  telefone: telefoneSchema,
});
export type ClienteCheckout = z.infer<typeof clienteCheckoutSchema>;

/** POST /vitrine/checkout (fatia 3). */
export const checkoutEntradaSchema = z.strictObject({
  cliente: clienteCheckoutSchema,
  endereco: enderecoEntregaSchema,
  metodoPagamento: metodoPagamentoSchema,
});
export type CheckoutEntrada = z.infer<typeof checkoutEntradaSchema>;
