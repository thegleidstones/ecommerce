import {
  type EstornoConflito,
  estornoConflitoSchema,
  type MotivoDivergencia,
  type PagamentoPainel,
  pagamentoPainelSchema,
} from '@ecommerce/contratos';
import type { ClienteApi } from './api';

/*
 * Estorno de pagamentos divergentes no painel (etapa 5, fatia 5b; decisão 0008): a chamada tipada e
 * as regras puras que decidem selo, botão e mensagens. A API confere tudo de novo (só o dono
 * estorna, e só o que ainda é estornável).
 */

// ------------------------------------------------------------------- chamadas

/**
 * Pede a devolução (202): o estorno roda no worker e o desfecho aparece no detalhe do pedido (ver
 * `estornoTerminou`). Devolve o pagamento com o estorno `solicitado`.
 */
export function estornarPagamento(
  api: ClienteApi,
  pedidoId: string,
  pagamentoId: string,
): Promise<PagamentoPainel> {
  return api.requisitar(
    `/painel/pedidos/${encodeURIComponent(pedidoId)}/pagamentos/${encodeURIComponent(pagamentoId)}/estornar`,
    pagamentoPainelSchema,
    { metodo: 'POST' },
  );
}

// ------------------------------------------------------------------- regras

export const ROTULO_DIVERGENCIA: Record<MotivoDivergencia, string> = {
  valor: 'Valor pago diferente do cobrado',
  pedido_encerrado: 'Pago depois que o pedido foi encerrado',
  sem_saldo: 'Pago depois de expirar, sem estoque para reservar de novo',
  pedido_cancelado: 'Pedido cancelado pela loja',
};

export type SituacaoDevolucao = 'a_devolver' | 'devolvendo' | 'devolvido' | 'falhou';

export const ROTULO_DEVOLUCAO: Record<SituacaoDevolucao, string> = {
  a_devolver: 'A devolver',
  devolvendo: 'Devolvendo',
  devolvido: 'Devolvido',
  falhou: 'Devolução falhou',
};

/** Situação do dinheiro a devolver; null quando o pagamento não é divergente. */
export function situacaoDevolucao(
  pagamento: Pick<PagamentoPainel, 'divergencia' | 'estorno'>,
): SituacaoDevolucao | null {
  if (!pagamento.divergencia) return null;
  switch (pagamento.estorno?.estado) {
    case 'solicitado':
      return 'devolvendo';
    case 'concluido':
      return 'devolvido';
    case 'falhou':
      return 'falhou';
    default:
      return 'a_devolver';
  }
}

/** Valor que a devolução leva de volta: o recebido, ou o cobrado se o recebido não veio. */
export function valorADevolver(
  pagamento: Pick<PagamentoPainel, 'valorCentavos' | 'valorRecebidoCentavos'>,
): number {
  return pagamento.valorRecebidoCentavos ?? pagamento.valorCentavos;
}

const MENSAGENS_ERRO_ESTORNO: Record<string, string> = {
  estorno_recusado:
    'O provedor recusou a devolução. Confira o saldo e a situação da cobrança na sua conta do provedor.',
  nao_estornavel: 'O provedor informou que esta cobrança não pode ser devolvida.',
  cobranca_inexistente: 'O provedor não encontrou esta cobrança.',
  credenciais_invalidas:
    'As credenciais do provedor não valem mais. Atualize-as em Integrações e tente de novo.',
  provedor_indisponivel:
    'O provedor deste pagamento não está disponível na loja. Confira em Integrações e tente de novo.',
  estorno_nao_confirmado:
    'O provedor não confirmou a devolução. Confira na sua conta do provedor e tente de novo.',
};

/** Texto da falha da devolução (o código já vem normalizado; o texto do provedor nunca aparece). */
export function mensagemErroEstorno(codigo: string | null): string {
  if (!codigo) return 'Falha ao devolver.';
  return Object.hasOwn(MENSAGENS_ERRO_ESTORNO, codigo)
    ? MENSAGENS_ERRO_ESTORNO[codigo]!
    : `Falha ao devolver (código ${codigo}).`;
}

const MENSAGENS_CONFLITO: Record<EstornoConflito['motivo'], string> = {
  nao_estornavel: 'Este pagamento não pode mais ser devolvido. Confira a situação atual.',
  estorno_em_andamento: 'A devolução deste pagamento já foi pedida e está em andamento.',
};

/** Texto do 409 da rota de estorno (corpo fora do esperado: mensagem genérica). */
export function mensagemConflitoEstorno(corpo: unknown): string {
  const conflito = estornoConflitoSchema.safeParse(corpo);
  return conflito.success
    ? MENSAGENS_CONFLITO[conflito.data.motivo]
    : 'O pagamento mudou. Confira a situação atual.';
}

/** O estorno pedido terminou (saiu de `solicitado`), com sucesso ou não. */
export function estornoTerminou(
  antes: Pick<PagamentoPainel, 'estorno'>,
  agora: Pick<PagamentoPainel, 'estorno'> | undefined,
): boolean {
  if (antes.estorno?.estado !== 'solicitado' || !agora) return false;
  return agora.estorno?.estado !== 'solicitado';
}
