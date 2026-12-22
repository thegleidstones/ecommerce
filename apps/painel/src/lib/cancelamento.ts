import {
  cancelamentoConflitoSchema,
  type MotivoNaoCancelavel,
  type PagamentoPainel,
  type PedidoDetalhePainel,
  pedidoDetalhePainelSchema,
} from '@ecommerce/contratos';
import type { ClienteApi } from './api';

/*
 * Cancelar pedido pago no painel (etapa 5, fatia 9b; decisão 0008): a chamada tipada e as regras
 * puras da seção. A API confere tudo de novo (dono e gerente, e o motivo que impede).
 */

/**
 * Cancela o pedido (202): devolve o detalhe com o pedido já `cancelado` e os itens de volta ao
 * estoque. A devolução do dinheiro roda no worker e aparece no pagamento (ver `estornoTerminou`).
 */
export function cancelarPedido(api: ClienteApi, pedidoId: string): Promise<PedidoDetalhePainel> {
  return api.requisitar(
    `/painel/pedidos/${encodeURIComponent(pedidoId)}/cancelar`,
    pedidoDetalhePainelSchema,
    { metodo: 'POST' },
  );
}

const TEXTO_MOTIVO: Record<MotivoNaoCancelavel, string> = {
  // Só aparece no 409: o pedido mudou depois de a tela abrir.
  nao_pago:
    'O pedido não está mais pago; ele pode já ter sido cancelado. Confira a situação atual.',
  etiqueta_ativa: 'O pedido tem etiqueta de envio. Cancele a etiqueta antes de cancelar o pedido.',
  ja_enviado: 'O pedido já foi entregue à transportadora e não pode mais ser cancelado aqui.',
  contestacao_aberta:
    'O comprador contestou o pagamento. Espere a decisão do provedor para cancelar o pedido.',
  pagamento_indisponivel:
    'O pagamento não pode ser devolvido agora. Confira a conexão com o provedor em Integrações.',
};

const TEXTO_ETIQUETA_EM_ANDAMENTO =
  'Há uma operação de etiqueta em andamento. Espere terminar para cancelar o pedido.';

export type SecaoCancelamento =
  { tipo: 'permitido' } | { tipo: 'impedido'; motivo: MotivoNaoCancelavel; texto: string };

/**
 * O que a seção mostra, ou null: sem a permissão, com o pedido fora de `pago` ou com a API antiga,
 * que não diz o motivo.
 */
export function secaoCancelamento(
  { cancelamento, envioEstado }: Pick<PedidoDetalhePainel, 'cancelamento' | 'envioEstado'>,
  podeCancelar: boolean,
): SecaoCancelamento | null {
  if (!podeCancelar) return null;
  if (cancelamento.permitido) return { tipo: 'permitido' };
  const { motivo } = cancelamento;
  if (!motivo || motivo === 'nao_pago') return null;
  // Nesses dois estados a seção Envio ainda não oferece o cancelamento da etiqueta.
  const emAndamento =
    motivo === 'etiqueta_ativa' &&
    (envioEstado === 'solicitado' || envioEstado === 'cancelamento_solicitado');
  return {
    tipo: 'impedido',
    motivo,
    texto: emAndamento ? TEXTO_ETIQUETA_EM_ANDAMENTO : TEXTO_MOTIVO[motivo],
  };
}

/** Quanto volta ao comprador se cancelar agora; null quando o dinheiro já voltou. */
export function valorDoCancelamento(
  pagamentos: readonly Pick<PagamentoPainel, 'status' | 'divergencia' | 'valorCentavos'>[],
): number | null {
  const pago = pagamentos.find((g) => g.status === 'aprovado' && g.divergencia === null);
  return pago?.valorCentavos ?? null;
}

/** Texto do 409 da rota (corpo fora do esperado: mensagem genérica). */
export function mensagemConflitoCancelamento(corpo: unknown): string {
  const conflito = cancelamentoConflitoSchema.safeParse(corpo);
  return conflito.success
    ? TEXTO_MOTIVO[conflito.data.motivo]
    : 'O pedido mudou. Confira a situação atual.';
}
