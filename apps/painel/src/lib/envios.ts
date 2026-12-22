import {
  type CompraEnvioEntrada,
  chaveNfeSchema,
  type EnvioConflito,
  type EnvioPainel,
  envioConflitoSchema,
  envioPainelSchema,
  type EstadoEnvio,
  type EstadoEtiqueta,
  type ImpressaoEnvioResposta,
  impressaoEnvioRespostaSchema,
  type OpcoesEnvioResposta,
  opcoesEnvioRespostaSchema,
} from '@ecommerce/contratos';
import type { ClienteApi } from './api';

/*
 * Etiqueta de envio no painel (etapa 5, fatia 8d-b; decisão 0009): as chamadas tipadas e as regras
 * puras que decidem selos, botões e mensagens. A API confere tudo de novo (`envios.gerir`, pedido
 * pago, estado do envio).
 */

// ------------------------------------------------------------------- chamadas

const rotaEnvio = (pedidoId: string, resto = '') =>
  `/painel/pedidos/${encodeURIComponent(pedidoId)}/envio${resto}`;

/** Pede a compra (202): roda no worker e o desfecho aparece no detalhe (ver `envioTerminou`). */
export function comprarEnvio(
  api: ClienteApi,
  pedidoId: string,
  corpo: CompraEnvioEntrada,
): Promise<EnvioPainel> {
  return api.requisitar(rotaEnvio(pedidoId), envioPainelSchema, { metodo: 'POST', corpo });
}

/** Cotação nova com os itens do pedido, para escolher o serviço da etiqueta. */
export function opcoesEnvio(api: ClienteApi, pedidoId: string): Promise<OpcoesEnvioResposta> {
  return api.requisitar(rotaEnvio(pedidoId, '/opcoes'), opcoesEnvioRespostaSchema, {
    metodo: 'POST',
  });
}

/** URL de impressão, pedida na hora (nunca guardada). */
export function imprimirEnvio(api: ClienteApi, pedidoId: string): Promise<ImpressaoEnvioResposta> {
  return api.requisitar(rotaEnvio(pedidoId, '/impressao'), impressaoEnvioRespostaSchema, {
    metodo: 'POST',
  });
}

/** Pede o cancelamento das etiquetas (202), também no worker. */
export function cancelarEnvio(api: ClienteApi, pedidoId: string): Promise<EnvioPainel> {
  return api.requisitar(rotaEnvio(pedidoId, '/cancelar'), envioPainelSchema, { metodo: 'POST' });
}

// ------------------------------------------------------------------- regras

export const ROTULO_ESTADO_ENVIO: Record<EstadoEnvio, string> = {
  solicitado: 'Solicitado',
  comprado: 'Comprado',
  gerado: 'Pronto para imprimir',
  cancelamento_solicitado: 'Cancelando',
  cancelado: 'Cancelado',
  falhou: 'Falhou',
  postado: 'Postado',
  entregue: 'Entregue',
  nao_entregue: 'Não entregue',
};

export const CLASSE_ESTADO_ENVIO: Record<EstadoEnvio, string> = {
  solicitado: 'etiqueta etiqueta-alerta',
  comprado: 'etiqueta etiqueta-alerta',
  gerado: 'etiqueta etiqueta-sucesso',
  cancelamento_solicitado: 'etiqueta etiqueta-alerta',
  cancelado: 'etiqueta',
  falhou: 'etiqueta etiqueta-alerta',
  postado: 'etiqueta etiqueta-sucesso',
  entregue: 'etiqueta etiqueta-sucesso',
  nao_entregue: 'etiqueta etiqueta-alerta',
};

export const ROTULO_ESTADO_ETIQUETA: Record<EstadoEtiqueta, string> = {
  pendente: 'Pendente',
  no_carrinho: 'No carrinho',
  comprada: 'Comprada',
  gerada: 'Gerada',
  cancelada: 'Cancelada',
  postada: 'Postada',
  entregue: 'Entregue',
  nao_entregue: 'Não entregue',
};

export interface AcoesEnvio {
  comprar: boolean;
  tentarDeNovo: boolean;
  imprimir: boolean;
  cancelar: boolean;
}

/**
 * Botões do envio. `podeGerirEnvio` (calculado pela API: pedido pago, sem pendência de pagamento,
 * frete com etiqueta) libera comprar e tentar de novo; `podeGerir` é a permissão `envios.gerir`.
 */
export function acoesEnvio(
  envio: Pick<EnvioPainel, 'estado'> | null,
  podeGerirEnvio: boolean,
  podeGerir: boolean,
): AcoesEnvio {
  const estado = envio?.estado ?? null;
  const compra = podeGerir && podeGerirEnvio;
  return {
    comprar: compra && (estado === null || estado === 'cancelado'),
    tentarDeNovo: compra && estado === 'falhou',
    imprimir: podeGerir && estado === 'gerado',
    cancelar: podeGerir && (estado === 'comprado' || estado === 'gerado'),
  };
}

const EM_ANDAMENTO: ReadonlySet<EstadoEnvio> = new Set(['solicitado', 'cancelamento_solicitado']);

/** O pedido ao worker (compra ou cancelamento) terminou: saiu do estado de espera. */
export function envioTerminou(
  antes: Pick<EnvioPainel, 'estado'>,
  agora: Pick<EnvioPainel, 'estado'> | null | undefined,
): boolean {
  if (!EM_ANDAMENTO.has(antes.estado) || !agora) return false;
  return agora.estado !== antes.estado;
}

const NAO_CONFIRMADO =
  'O Melhor Envio não confirmou a operação. Confira na sua conta do Melhor Envio e tente de novo.';

const MENSAGENS_ERRO_ENVIO: Record<string, string> = {
  saldo_insuficiente:
    'Saldo insuficiente na carteira do Melhor Envio. Recarregue a carteira e tente de novo.',
  cancelamento_recusado:
    'O Melhor Envio recusou o cancelamento: a etiqueta provavelmente já foi postada.',
  sem_confirmacao: NAO_CONFIRMADO,
  compra_nao_confirmada: NAO_CONFIRMADO,
  geracao_nao_confirmada: NAO_CONFIRMADO,
  cancelamento_nao_confirmado: NAO_CONFIRMADO,
  credenciais_invalidas:
    'A conexão com o Melhor Envio não vale mais. Conecte de novo em Integrações e tente de novo.',
  reautorizar:
    'A conexão com o Melhor Envio não vale mais. Conecte de novo em Integrações e tente de novo.',
  aplicativo_recusado: 'O Melhor Envio recusou a conexão da plataforma. Tente de novo mais tarde.',
  remetente_incompleto:
    'Faltam dados do remetente. Complete os dados de envio da loja e tente de novo.',
  medidas_incompletas:
    'Faltam peso ou medidas em algum produto do pedido. Complete o cadastro e tente de novo.',
  servico_invalido: 'O serviço de frete não vale mais para este pedido. Tente de novo.',
  provedor_indisponivel:
    'O Melhor Envio não está disponível na loja. Confira em Integrações e tente de novo.',
  limite_provedor: 'O Melhor Envio pediu uma pausa. Aguarde alguns minutos e tente de novo.',
  etiqueta_cancelada: 'Uma etiqueta foi cancelada no Melhor Envio. Tente de novo.',
  volume_sem_produtos: 'Um volume ficou sem produtos. Tente de novo.',
  envio_concorrente: 'Outra operação mexeu nesta etiqueta ao mesmo tempo. Tente de novo.',
  requisicao_recusada:
    'O Melhor Envio recusou o pedido. Confira os dados de envio e tente de novo.',
  resposta_invalida: 'O Melhor Envio respondeu algo inesperado. Tente de novo mais tarde.',
};

/** Texto da falha do envio (o código já vem normalizado; o texto do provedor nunca aparece). */
export function mensagemErroEnvio(codigo: string | null): string {
  if (!codigo) return 'Falha na etiqueta.';
  return Object.hasOwn(MENSAGENS_ERRO_ENVIO, codigo)
    ? MENSAGENS_ERRO_ENVIO[codigo]!
    : `Falha na etiqueta (código ${codigo}).`;
}

const MENSAGENS_CONFLITO: Record<EnvioConflito['motivo'], string> = {
  nao_pago: 'O pedido não está pago.',
  pendencia_pagamento:
    'O pagamento deste pedido foi devolvido ou está contestado. Resolva antes de enviar.',
  envio_existente: 'Este pedido já tem etiqueta. Confira a situação atual.',
  envio_em_andamento: 'Já há uma operação de etiqueta em andamento. Aguarde e atualize a página.',
  servico_obrigatorio: 'Escolha o serviço de frete da etiqueta.',
  servico_indisponivel: 'O serviço escolhido não está mais disponível. Escolha outro.',
  frete_indisponivel: 'A loja não tem frete ativo. Confira em Integrações.',
  sem_etiqueta: 'O frete ativo da loja não gera etiquetas.',
  nao_cancelavel: 'Esta etiqueta não pode mais ser cancelada. Confira a situação atual.',
  sem_envio: 'A etiqueta ainda não está pronta para imprimir.',
};

/** Motivo do 409 das rotas de envio, ou null com corpo fora do esperado. */
export function motivoConflitoEnvio(corpo: unknown): EnvioConflito['motivo'] | null {
  const conflito = envioConflitoSchema.safeParse(corpo);
  return conflito.success ? conflito.data.motivo : null;
}

/** Texto do 409 das rotas de envio (corpo fora do esperado: mensagem genérica). */
export function mensagemConflitoEnvio(corpo: unknown): string {
  const motivo = motivoConflitoEnvio(corpo);
  return motivo ? MENSAGENS_CONFLITO[motivo] : 'O envio mudou. Confira a situação atual.';
}

/**
 * Erro do campo da chave da NF-e (pelo contrato: 44 dígitos com dígito verificador; espaços e
 * pontuação são ignorados), ou null se vale.
 */
export function validarChaveNfe(texto: string): string | null {
  if (!texto.trim()) return 'Informe a chave de acesso da NF-e.';
  return chaveNfeSchema.safeParse(texto).success ? null : 'Chave da NF-e inválida.';
}
