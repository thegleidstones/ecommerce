import type {
  AcaoEventosResposta,
  EventoProblema,
  ListaEventosProblemaResposta,
} from '@ecommerce/contratos';

export type AcaoEventos = 'reenviar' | 'descartar';

export interface ResumoAcao {
  tipo: 'sucesso' | 'alerta' | 'erro';
  texto: string;
}

/** Os tipos que algum consumidor da API trata: só eles podem falhar. */
const NOME_EVENTO: Readonly<Record<string, string>> = {
  'pedido.criado': 'Pedido criado',
  'pedido.pago': 'Pedido pago',
  'pedido.expirado': 'Pedido expirado',
  'pedido.cancelado': 'Pedido cancelado',
  'pagamento.criado': 'Cobrança criada',
  'pagamento.notificado': 'Aviso do provedor de pagamento',
  'pagamento.divergente': 'Pagamento divergente',
  'pagamento.estorno_solicitado': 'Estorno solicitado',
  'pagamento.estorno_falhou': 'Estorno que falhou',
  'pagamento.estornado': 'Pagamento estornado',
  'pagamento.contestado': 'Pagamento contestado',
  'pagamento.contestacao_encerrada': 'Contestação encerrada',
  'pagamento_falso.webhook_pendente': 'Aviso do pagamento de teste',
  'envio.solicitado': 'Etiqueta solicitada',
  'envio.cancelamento_solicitado': 'Cancelamento de etiqueta',
  'envio.rastreio_notificado': 'Aviso de rastreio',
  'envio.falhou': 'Etiqueta que falhou',
  'envio.postado': 'Envio postado',
  'envio.entregue': 'Envio entregue',
  'envio.nao_entregue': 'Envio não entregue',
  'integracao.teste_solicitado': 'Teste de integração',
  'integracao.reautorizar': 'Integração desconectada',
  'convite.criado': 'Convite do dono',
  'senha.redefinicao_solicitada': 'Link para redefinir a senha',
  'senha.alterada': 'Aviso de senha alterada',
  'loja.suspensa': 'Loja suspensa',
  'loja.reativada': 'Loja reativada',
  'loja.contato_alterado': 'Contato da loja alterado',
  'produto.criado': 'Produto criado',
  'produto.atualizado': 'Produto atualizado',
  'produto.arquivado': 'Produto arquivado',
  'estoque.alterado': 'Estoque alterado',
  'tema.publicado': 'Aparência publicada',
  invalido: 'Evento inválido',
};

const TEXTO_MOTIVO: Readonly<Record<string, string>> = {
  desconhecido: 'Motivo desconhecido',
  evento_invalido: 'Dados do evento inválidos',
  'provedor_pagamento:sem_integracao': 'Loja sem integração de pagamento ativa',
  'provedor_pagamento:credenciais_invalidas': 'Chave recusada pelo provedor de pagamento',
  'provedor_pagamento:requisicao_recusada': 'Cobrança recusada pelo provedor de pagamento',
  'provedor_pagamento:valor_invalido': 'Valor da cobrança inválido',
  'provedor_pagamento:pix_invalido': 'Código Pix inválido do provedor de pagamento',
  'provedor_pagamento:fatura_invalida': 'Página de pagamento inválida do provedor',
  'webhook_falso:sem_integracao': 'Loja sem o pagamento de teste ativo',
  'webhook_falso:assinatura_recusada': 'Aviso do pagamento de teste com assinatura recusada',
  'webhook_falso:dados_invalidos': 'Aviso do pagamento de teste com dados inválidos',
  'erro:ErroProvedorPagamento': 'Falha no provedor de pagamento',
  'erro:ErroProvedorFrete': 'Falha no provedor de frete',
  'erro:ErroProvedorEmail': 'Falha no provedor de e-mail',
};

/** Sem nome conhecido, aparece o próprio código: dá para procurar no log e no código-fonte. */
const legivel = (nomes: Readonly<Record<string, string>>, codigo: string): string =>
  Object.hasOwn(nomes, codigo) ? nomes[codigo]! : codigo;

export const nomeDoEvento = (tipo: string): string => legivel(NOME_EVENTO, tipo);
export const textoDoMotivo = (motivo: string): string => legivel(TEXTO_MOTIVO, motivo);

/** O malformado só serve para descartar: quem não descarta não tem o que fazer com ele. */
export function podeSelecionar(
  { reenviavel }: Pick<EventoProblema, 'reenviavel'>,
  descarta: boolean,
): boolean {
  return reenviavel || descarta;
}

export const contarEventos = (total: number): string =>
  `${total} ${total === 1 ? 'evento' : 'eventos'}`;

/** A própria página, ou a última que ainda tem eventos. */
export function paginaValida({
  itens,
  total,
  pagina,
  porPagina,
}: ListaEventosProblemaResposta): number {
  if (itens.length > 0) return pagina;
  return Math.max(1, Math.min(pagina - 1, Math.ceil(total / porPagina)));
}

export function resumoDaAcao(
  acao: AcaoEventos,
  { feitos, ignorados, naoProcessados }: AcaoEventosResposta,
): ResumoAcao {
  const um = feitos === 1;
  const frases: string[] = [];
  if (feitos > 0 && acao === 'reenviar') {
    frases.push(
      `${contarEventos(feitos)} ${um ? 'voltou' : 'voltaram'} à fila. O que falhar de novo volta a esta lista em alguns minutos.`,
    );
  } else if (feitos > 0) {
    frases.push(`${contarEventos(feitos)} ${um ? 'descartado' : 'descartados'}.`);
  }
  if (ignorados > 0) {
    frases.push(
      acao === 'reenviar'
        ? `Sem efeito em ${contarEventos(ignorados)}: já não estava na lista ou não dá para reenviar.`
        : `Sem efeito em ${contarEventos(ignorados)}: já não estava na lista.`,
    );
  }
  if (naoProcessados > 0) {
    frases.push(
      `A fila falhou antes de terminar: ${naoProcessados === 1 ? 'falta' : 'faltam'} ${contarEventos(naoProcessados)}. Tente de novo.`,
    );
  }
  return {
    tipo: naoProcessados > 0 ? 'erro' : ignorados > 0 ? 'alerta' : 'sucesso',
    texto: frases.join(' '),
  };
}
