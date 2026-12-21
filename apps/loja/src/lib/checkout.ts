import {
  checkoutConflitoSchema,
  pedidoRespostaSchema,
  type MetodoPagamento,
} from '@ecommerce/contratos';

/*
 * Regras puras da página de checkout (etapa 4b, fatia 3b): o estado do formulário e o que fazer
 * com cada resposta da API. Sem Next aqui, para os testes unitários.
 */

export const CAMPOS_CHECKOUT = [
  'email',
  'nome',
  'cpf',
  'telefone',
  'logradouro',
  'numero',
  'complemento',
  'bairro',
  'cidade',
  'uf',
  'metodoPagamento',
] as const;
export type CampoCheckout = (typeof CAMPOS_CHECKOUT)[number];

/** Mensagem por campo (lista fechada, em português; nunca o texto do Zod nem o valor enviado). */
export const MENSAGENS_CAMPO: Record<CampoCheckout, string> = {
  email: 'Informe um e-mail válido.',
  nome: 'Informe o nome completo.',
  cpf: 'Informe um CPF válido.',
  telefone: 'Informe um telefone com DDD.',
  logradouro: 'Informe a rua.',
  numero: 'Informe o número.',
  complemento: 'Complemento até 100 caracteres.',
  bairro: 'Informe o bairro.',
  cidade: 'Informe a cidade.',
  uf: 'Escolha o estado.',
  metodoPagamento: 'Escolha a forma de pagamento.',
};

export const AVISOS_CHECKOUT = {
  total_alterado: 'O valor do pedido mudou. Confira o novo total e confirme.',
  em_andamento: 'Seu pedido ainda está sendo processado. Aguarde um instante e envie de novo.',
  limite: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
  chave_usada: 'Os dados mudaram desde a última tentativa. Confira e envie de novo.',
  verificacao: 'Não foi possível confirmar que você não é um robô. Tente de novo.',
  metodo_indisponivel: 'Esta forma de pagamento não está disponível. Escolha outra.',
  pagamento_indisponivel:
    'Esta loja não está recebendo pagamentos no momento. Tente de novo mais tarde.',
  frete_indisponivel: 'Esta loja não está fazendo entregas no momento. Tente de novo mais tarde.',
  frete_fora_do_ar: 'Não foi possível calcular o frete agora. Tente de novo em instantes.',
  frete_alterado: 'As opções de entrega mudaram. Escolha a entrega de novo antes de finalizar.',
  sem_entrega: 'Não entregamos neste CEP.',
  invalido: 'Confira os campos destacados.',
  sem_cep: 'Informe o CEP para calcular o frete antes de finalizar.',
  falha: 'Não foi possível finalizar agora. Tente de novo em instantes.',
} as const;
export type AvisoCheckout = keyof typeof AVISOS_CHECKOUT;

const ID_OPCAO_FRETE = /^[A-Za-z0-9_-]{1,64}$/;

/** Id de opção de frete bem formado (cookie ou formulário da escolha), ou null. */
export function idOpcaoFreteValido(valor: unknown): string | null {
  return typeof valor === 'string' && ID_OPCAO_FRETE.test(valor) ? valor : null;
}

/**
 * Opção que a página marca e cobra: a do cookie, se ainda estiver na cotação; senão a primeira (a
 * mais barata, a mesma que a API usa sem escolha).
 */
export function opcaoMarcada<T extends { id: string }>(
  opcoes: readonly T[],
  escolhida: string | null,
): T | null {
  return opcoes.find((o) => o.id === escolhida) ?? opcoes[0] ?? null;
}

/** Estado do formulário de compra (useActionState). Volta igual ao enviado quando há erro. */
export interface EstadoCheckout {
  /** Idempotency-Key desta tentativa (UUID gerado no servidor). */
  chave: string;
  /** Total que a página mostrou, conferido pela API. */
  totalCentavos: number;
  valores: Record<CampoCheckout, string>;
  erros: Partial<Record<CampoCheckout, string>>;
  aviso: AvisoCheckout | null;
  /** Muda a cada resposta, para o formulário remontar com os valores devolvidos. */
  versao: number;
}

/**
 * Formulário vazio, com a primeira forma de pagamento que a loja aceita já marcada (etapa 5,
 * fatia 4b: as formas vêm da API, na ordem do contrato).
 */
export function estadoInicial(
  chave: string,
  totalCentavos: number,
  metodos: readonly MetodoPagamento[],
): EstadoCheckout {
  const valores = Object.fromEntries(CAMPOS_CHECKOUT.map((c) => [c, ''])) as Record<
    CampoCheckout,
    string
  >;
  valores.metodoPagamento = metodos[0] ?? '';
  return { chave, totalCentavos, valores, erros: {}, aviso: null, versao: 0 };
}

/** O que a página faz com a resposta do checkout. */
export type DestinoCheckout =
  | { tipo: 'pedido'; pedidoId: string }
  | { tipo: 'carrinho'; erro: 'sem_saldo' | null }
  | { tipo: 'aviso'; aviso: AvisoCheckout; novaChave: boolean; totalCentavos?: number };

const aviso = (a: AvisoCheckout, novaChave = false): DestinoCheckout => ({
  tipo: 'aviso',
  aviso: a,
  novaChave,
});

/**
 * Resposta da API → destino. Corpo fora do contrato nunca vira redirecionamento: só um aviso.
 * 5xx mantém a chave (repetir é seguro: a API devolve o mesmo pedido se ele foi criado).
 */
export function interpretarCheckout(status: number, corpo: unknown): DestinoCheckout {
  if (status === 200 || status === 201) {
    const pedido = pedidoRespostaSchema.safeParse(corpo);
    return pedido.success ? { tipo: 'pedido', pedidoId: pedido.data.id } : aviso('falha');
  }
  if (status === 409) {
    const conflito = checkoutConflitoSchema.safeParse(corpo);
    if (!conflito.success) return aviso('falha');
    switch (conflito.data.motivo) {
      case 'ja_finalizado':
        return { tipo: 'pedido', pedidoId: conflito.data.pedidoId };
      case 'total_alterado':
        return {
          tipo: 'aviso',
          aviso: 'total_alterado',
          novaChave: false,
          totalCentavos: conflito.data.totalCentavos,
        };
      case 'sem_saldo':
        return { tipo: 'carrinho', erro: 'sem_saldo' };
      case 'carrinho_vazio':
        return { tipo: 'carrinho', erro: null };
      case 'em_andamento':
        return aviso('em_andamento');
      case 'metodo_indisponivel':
        return aviso('metodo_indisponivel');
      case 'pagamento_indisponivel':
        return aviso('pagamento_indisponivel');
      case 'frete_indisponivel':
        return aviso('frete_indisponivel');
      // A escolha muda o corpo: a próxima tentativa vai com outra chave.
      case 'frete_alterado':
        return aviso('frete_alterado', true);
      case 'sem_entrega':
        return aviso('sem_entrega');
    }
  }
  // Provedor de frete fora do ar e a loja sem contingência: nada foi criado, a mesma chave serve.
  if (
    status === 503 &&
    checkoutConflitoSchema.safeParse(corpo).data?.motivo === 'frete_indisponivel'
  ) {
    return aviso('frete_fora_do_ar');
  }
  if (status === 429) return aviso('limite');
  if (status === 422) return aviso('chave_usada', true);
  if (status === 400) {
    const recusa =
      typeof corpo === 'object' && corpo !== null && 'motivo' in corpo ? corpo.motivo : null;
    return recusa === 'verificacao_humana' ? aviso('verificacao') : aviso('invalido');
  }
  return aviso('falha');
}

/** Campo do formulário a partir do caminho do erro do Zod (cliente.cpf → cpf). */
export function campoDoErro(caminho: readonly PropertyKey[]): CampoCheckout | null {
  const ultimo = caminho.at(-1);
  return typeof ultimo === 'string' && (CAMPOS_CHECKOUT as readonly string[]).includes(ultimo)
    ? (ultimo as CampoCheckout)
    : null;
}
