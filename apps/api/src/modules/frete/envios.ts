import { ConflictException } from '@nestjs/common';
import type { EnvioConflito, EstadoEnvio, EstadoEtiqueta } from '@ecommerce/contratos';

/** Evento do outbox que pede ao worker a compra das etiquetas (só ids e a marca; fatia 8d). */
export const EVENTO_ENVIO_SOLICITADO = 'envio.solicitado';
/** Evento do outbox que pede ao worker o cancelamento das etiquetas pagas. */
export const EVENTO_ENVIO_CANCELAMENTO = 'envio.cancelamento_solicitado';

const MENSAGENS: Record<EnvioConflito['motivo'], string> = {
  nao_pago: 'O pedido ainda não está pago.',
  pendencia_pagamento: 'O pagamento do pedido foi estornado ou está em contestação.',
  envio_existente: 'O pedido já tem etiqueta.',
  envio_em_andamento: 'A etiqueta deste pedido está sendo processada.',
  servico_obrigatorio: 'Escolha o serviço de frete da etiqueta.',
  servico_indisponivel: 'Este serviço de frete não está mais disponível para o pedido.',
  frete_indisponivel: 'A loja não tem frete ativo.',
  sem_etiqueta: 'O frete ativo da loja não gera etiqueta.',
  nao_cancelavel: 'Esta etiqueta não pode ser cancelada.',
  sem_envio: 'O pedido não tem etiqueta pronta para imprimir.',
};

export const conflitoEnvio = (motivo: EnvioConflito['motivo'], mensagem = MENSAGENS[motivo]) =>
  new ConflictException({ mensagem, motivo } satisfies EnvioConflito);

/** Etiquetas já pagas no provedor (cancelar devolve o saldo). */
export const PAGAS: readonly EstadoEtiqueta[] = ['comprada', 'gerada'];

/** Etiquetas que já estão no provedor e podem estar pagas (no carrinho, a compra pode ter ocorrido). */
export const COMPROMETIDAS: readonly EstadoEtiqueta[] = ['no_carrinho', ...PAGAS];

/**
 * Estado do envio a partir das etiquetas que não foram canceladas: todas geradas → `gerado`; todas
 * pagas → `comprado`; nenhuma paga → `cancelado`; senão `falhou`. Usado quando o cancelamento não
 * se conclui (o envio volta ao que as etiquetas dizem).
 */
export function estadoPelasEtiquetas(estados: readonly EstadoEtiqueta[]): EstadoEnvio {
  const vigentes = estados.filter((e) => e !== 'cancelada');
  if (!vigentes.some((e) => PAGAS.includes(e))) return 'cancelado';
  if (vigentes.every((e) => e === 'gerada')) return 'gerado';
  if (vigentes.every((e) => PAGAS.includes(e))) return 'comprado';
  return 'falhou';
}
