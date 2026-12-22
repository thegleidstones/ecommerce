import { ConflictException } from '@nestjs/common';
import type { CancelamentoConflito, MotivoNaoCancelavel } from '@ecommerce/contratos';
import type { ImpedimentoDoEnvio } from '../frete/envios.service.js';

const MENSAGENS: Record<MotivoNaoCancelavel, string> = {
  nao_pago: 'Só um pedido pago pode ser cancelado aqui.',
  etiqueta_ativa: 'O pedido tem etiqueta de envio. Cancele a etiqueta antes de cancelar o pedido.',
  ja_enviado: 'O pedido já foi entregue à transportadora.',
  contestacao_aberta: 'O pagamento está em contestação: aguarde a decisão do provedor.',
  pagamento_indisponivel:
    'O pagamento não pode ser devolvido agora. Confira a conexão com o provedor em Integrações.',
};

export const conflitoCancelamento = (motivo: MotivoNaoCancelavel) =>
  new ConflictException({ mensagem: MENSAGENS[motivo], motivo } satisfies CancelamentoConflito);

/** O que a regra olha num pagamento do pedido. */
export interface PagamentoDoCancelamento {
  status: string;
  idExterno: string | null;
  divergencia: string | null;
  contestacao: string | null;
}

/**
 * O pagamento que pagou o pedido: aprovado ou, se o dinheiro já voltou (estorno no provedor ou
 * contestação perdida), estornado. Os divergentes são de outras tentativas e têm devolução própria.
 */
export function pagamentoDoPedido<T extends PagamentoDoCancelamento>(
  pagamentos: readonly T[],
): T | undefined {
  const validos = pagamentos.filter((p) => p.divergencia === null);
  return (
    validos.find((p) => p.status === 'aprovado') ?? validos.find((p) => p.status === 'estornado')
  );
}

/**
 * Por que o pedido não pode ser cancelado (decisão 0008), ou null. Não olha o provedor: com o
 * pagamento ainda `aprovado`, quem chama confere se ele está disponível para a devolução.
 */
export function impedimentoCancelamento(dados: {
  statusPedido: string;
  envio: ImpedimentoDoEnvio | null;
  pagamento: PagamentoDoCancelamento | undefined;
}): MotivoNaoCancelavel | null {
  const { statusPedido, envio, pagamento } = dados;
  if (statusPedido !== 'pago') return 'nao_pago';
  if (envio) return envio;
  if (pagamento?.contestacao === 'aberta') return 'contestacao_aberta';
  if (!pagamento || (pagamento.status === 'aprovado' && !pagamento.idExterno)) {
    return 'pagamento_indisponivel';
  }
  return null;
}
