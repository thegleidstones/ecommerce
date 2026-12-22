import { ConflictException } from '@nestjs/common';
import type { EnvioConflito, EstadoEnvio, EstadoEtiqueta } from '@ecommerce/contratos';
import type { SituacaoEtiqueta } from './provedor-frete.js';

/** Evento do outbox que pede ao worker a compra das etiquetas (só ids e a marca; fatia 8d). */
export const EVENTO_ENVIO_SOLICITADO = 'envio.solicitado';
/** Evento do outbox que pede ao worker o cancelamento das etiquetas pagas. */
export const EVENTO_ENVIO_CANCELAMENTO = 'envio.cancelamento_solicitado';
/** Evento do outbox de um aviso de rastreio aceito (só o id do envio; fatia 8e). */
export const EVENTO_ENVIO_RASTREIO = 'envio.rastreio_notificado';
/** Eventos do outbox do que aconteceu com o envio (só ids; ver registrarFatoEnvio). */
export const EVENTO_ENVIO_POSTADO = 'envio.postado';
export const EVENTO_ENVIO_ENTREGUE = 'envio.entregue';
export const EVENTO_ENVIO_NAO_ENTREGUE = 'envio.nao_entregue';
export const EVENTO_ENVIO_FALHOU = 'envio.falhou';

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

/** Etiquetas que a transportadora já recebeu: não cancelam mais. */
export const POSTADAS: readonly EstadoEtiqueta[] = ['postada', 'nao_entregue', 'entregue'];

/** Etiquetas geradas ou além: a compra não tem mais nada a fazer nelas. */
export const GERADAS: readonly EstadoEtiqueta[] = ['gerada', ...POSTADAS];

/** Etiquetas já pagas no provedor (cancelar devolve o saldo, até a postagem). */
export const PAGAS: readonly EstadoEtiqueta[] = ['comprada', ...GERADAS];

/** Etiquetas que já estão no provedor e podem estar pagas (no carrinho, a compra pode ter ocorrido). */
export const COMPROMETIDAS: readonly EstadoEtiqueta[] = ['no_carrinho', ...PAGAS];

/** Ordem em que uma etiqueta avança (a cancelada fica de fora: é final). */
const ORDEM: readonly EstadoEtiqueta[] = ['pendente', 'no_carrinho', ...PAGAS];

/**
 * Estado da etiqueta depois de uma consulta ao provedor. Só avança (gerada → postada → não entregue
 * → entregue): consulta atrasada ou aviso fora de ordem não regride. Etiqueta já postada ignora o
 * cancelamento, e a cancelada não volta.
 */
export function estadoPelaSituacao(atual: EstadoEtiqueta, s: SituacaoEtiqueta): EstadoEtiqueta {
  if (atual === 'cancelada') return atual;
  if (s.cancelado && !s.postado) return POSTADAS.includes(atual) ? atual : 'cancelada';
  const visto: EstadoEtiqueta = s.entregue
    ? 'entregue'
    : s.naoEntregue
      ? 'nao_entregue'
      : s.postado
        ? 'postada'
        : s.gerado
          ? 'gerada'
          : s.pago
            ? 'comprada'
            : atual;
  return ORDEM.indexOf(visto) > ORDEM.indexOf(atual) ? visto : atual;
}

/** Códigos da consulta a gravar na etiqueta: nunca apaga um já gravado. */
export function codigosDaSituacao(s: SituacaoEtiqueta): { rastreio?: string; protocolo?: string } {
  return {
    ...(s.rastreio ? { rastreio: s.rastreio } : {}),
    ...(s.protocolo ? { protocolo: s.protocolo } : {}),
  };
}

/**
 * Estado do envio a partir das etiquetas que não foram canceladas. Nenhuma paga → `cancelado`;
 * alguma sem pagar → `falhou` (mesmo com outra já postada: falta comprar um volume); todas entregues
 * → `entregue`; alguma não entregue → `nao_entregue`; alguma postada ou entregue → `postado`; todas
 * geradas → `gerado`; senão `comprado`.
 */
export function estadoPelasEtiquetas(estados: readonly EstadoEtiqueta[]): EstadoEnvio {
  const vigentes = estados.filter((e) => e !== 'cancelada');
  if (!vigentes.some((e) => PAGAS.includes(e))) return 'cancelado';
  if (!vigentes.every((e) => PAGAS.includes(e))) return 'falhou';
  if (vigentes.every((e) => e === 'entregue')) return 'entregue';
  if (vigentes.includes('nao_entregue')) return 'nao_entregue';
  if (vigentes.some((e) => POSTADAS.includes(e))) return 'postado';
  return vigentes.every((e) => e === 'gerada') ? 'gerado' : 'comprado';
}
