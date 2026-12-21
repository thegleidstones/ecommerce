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

/**
 * POST /vitrine/checkout. `totalEsperadoCentavos` é o total que a página mostrou: só serve para
 * conferir (o que vale é o preço relido do banco). Diferente disso, 409 `total_alterado`.
 */
export const checkoutEntradaSchema = z.strictObject({
  cliente: clienteCheckoutSchema,
  endereco: enderecoEntregaSchema,
  metodoPagamento: metodoPagamentoSchema,
  totalEsperadoCentavos: z.int().min(0),
  /**
   * Token do desafio anti-robô (Turnstile). Opcional aqui: quem exige é o verificador da API. Vale uma vez só: fica fora do resumo do
   * corpo usado pela idempotência, para a repetição com a mesma chave não virar 422.
   */
  verificacaoHumana: z.string().min(1).max(2048).optional(),
  /**
   * Opção de frete escolhida (id da cotação; etapa 5, fatia 8c). Sem ela vale a mais barata. O
   * valor nunca vem daqui: a API cota de novo. Fora da cotação atual: 409 `frete_alterado`.
   */
  opcaoFreteId: z.string().min(1).max(64).optional(),
});
export type CheckoutEntrada = z.infer<typeof checkoutEntradaSchema>;

/** POST /vitrine/frete/cotacao (os itens vêm do carrinho). */
export const cotacaoFreteEntradaSchema = z.strictObject({ cep: cepSchema });
export type CotacaoFreteEntrada = z.infer<typeof cotacaoFreteEntradaSchema>;

/** Id da opção de frete de contingência (o provedor fora do ar; valor e prazo da loja). */
export const ID_FRETE_CONTINGENCIA = 'contingencia';

/**
 * Uma opção de frete. `prazoDias` já soma os dias para postar da loja. `transportadora`: null na
 * contingência e no frete de teste.
 */
/** Maior frete aceito de um provedor (R$ 100 mil): acima disso, a opção é descartada. */
export const MAX_VALOR_FRETE_CENTAVOS = 10_000_000;

export const opcaoFreteSchema = z.object({
  id: z.string().min(1).max(64),
  nome: z.string().max(200),
  transportadora: z.string().max(200).nullable(),
  prazoDias: z.int().min(0).max(400),
  valorCentavos: z.int().min(0).max(MAX_VALOR_FRETE_CENTAVOS),
});
export type OpcaoFrete = z.infer<typeof opcaoFreteSchema>;

/**
 * Opções ordenadas por valor (empate: menor prazo). Vazia: nenhuma transportadora atende o CEP. O
 * provedor fora do ar sem contingência na loja: 503 `{ motivo: 'frete_indisponivel' }`.
 */
export const cotacaoFreteRespostaSchema = z.object({ opcoes: z.array(opcaoFreteSchema) });
export type CotacaoFreteResposta = z.infer<typeof cotacaoFreteRespostaSchema>;

/** Corpo dos 409 do checkout (e da cotação do frete). Nada é criado. */
export const checkoutConflitoSchema = z.discriminatedUnion('motivo', [
  z.object({ motivo: z.literal('sem_saldo'), variacaoIds: z.array(z.uuid()).min(1) }),
  z.object({ motivo: z.literal('total_alterado'), totalCentavos: z.int().min(0) }),
  z.object({ motivo: z.literal('carrinho_vazio') }),
  /** Outra finalização do mesmo carrinho ainda não terminou. */
  z.object({ motivo: z.literal('em_andamento') }),
  /**
   * O carrinho continua com exatamente os itens de um pedido dele que aguarda pagamento (a limpeza
   * depois do pedido falhou): a página leva ao pedido em vez de criar outro.
   */
  z.object({ motivo: z.literal('ja_finalizado'), pedidoId: z.uuid() }),
  /**
   * A integração de pagamento ativa da loja não aceita a forma escolhida (etapa 5, fatia 4a: o dono
   * escolhe as formas aceitas em Integrações).
   */
  z.object({ motivo: z.literal('metodo_indisponivel') }),
  /** A loja não tem integração de pagamento ativa (etapa 5; decisão 0008). */
  z.object({ motivo: z.literal('pagamento_indisponivel') }),
  /**
   * A loja não tem integração de frete ativa (etapa 5, fatia 8a; decisão 0009). Com status 503, o
   * mesmo motivo: o provedor está fora do ar e a loja não tem frete de contingência (fatia 8c).
   */
  z.object({ motivo: z.literal('frete_indisponivel') }),
  /** A opção de frete escolhida não está mais na cotação (fatia 8c): a página cota de novo. */
  z.object({ motivo: z.literal('frete_alterado') }),
  /** Nenhuma transportadora entrega no CEP (fatia 8c). */
  z.object({ motivo: z.literal('sem_entrega') }),
]);
export type CheckoutConflito = z.infer<typeof checkoutConflitoSchema>;
