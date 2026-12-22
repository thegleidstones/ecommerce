import type {
  AcaoHistoricoLoja,
  AutorAuditoria,
  RegistroAuditoriaResposta,
} from '@ecommerce/contratos';
import { z } from 'zod';

/** Textos do histórico da loja (etapa 7, fatia 5b). Só usam `acao`, `alvo` e `dados.recurso`. */

export const ROTULO_AUTOR: Record<AutorAuditoria, string> = {
  lojista: 'Pessoas da loja',
  equipe_suporte: 'Equipe de suporte',
  sistema: 'Sistema',
};

const TEXTO_PADRAO = 'Alteração na loja';

const TEXTO_ACAO: Record<AcaoHistoricoLoja, string> = {
  'acesso_assistido.iniciado': 'Entrou no painel da loja',
  'acesso_assistido.alteracao': TEXTO_PADRAO,
  'acesso_assistido.encerrado': 'Saiu do painel da loja',
  'aparencia.imagem_enviada': 'Imagem da aparência enviada',
  'aparencia.imagem_trocada': 'Imagem da aparência trocada',
  'aparencia.imagem_excluida': 'Imagem da aparência excluída',
  'convite.criado': 'Convite do dono criado',
  'envio.solicitado': 'Compra da etiqueta de envio pedida',
  'envio.comprado': 'Etiqueta de envio comprada',
  'envio.gerado': 'Etiqueta de envio pronta',
  'envio.cancelamento_solicitado': 'Cancelamento da etiqueta pedido',
  'envio.cancelado': 'Etiqueta de envio cancelada',
  'envio.falhou': 'Falha no envio',
  'envio.postado': 'Pedido postado',
  'envio.entregue': 'Pedido entregue',
  'envio.nao_entregue': 'Pedido não entregue',
  'envio.cancelamento_recusado': 'Cancelamento da etiqueta recusado',
  'envio.etiqueta_cancelada': 'Etiqueta cancelada fora da plataforma',
  'frete.dados_alterados': 'Dados de envio alterados',
  'integracao.ativada': 'Integração ativada',
  'integracao.conectada': 'Integração conectada',
  'integracao.desativada': 'Integração desativada',
  'integracao.desconectada': 'Integração desconectada',
  'integracao.metodos_alterados': 'Formas de pagamento alteradas',
  'integracao.renovacao_recusada': 'Renovação da integração recusada',
  'integracao.renovada': 'Autorização da integração renovada',
  'integracao.testada': 'Conexão da integração testada',
  'integracao.teste_solicitado': 'Teste da integração pedido',
  'loja.ativada': 'Loja ativada',
  'loja.cadastrada': 'Loja cadastrada',
  'loja.contato_alterado': 'E-mail de contato alterado',
  'loja.reativada': 'Loja reativada',
  'loja.suspensa': 'Loja suspensa',
  'pagamento.contestacao_encerrada': 'Contestação de pagamento encerrada',
  'pagamento.contestado': 'Pagamento contestado pelo comprador',
  'pagamento.estornado': 'Pagamento devolvido ao comprador',
  'pagamento.estornado_fora': 'Pagamento devolvido fora da plataforma',
  'pagamento.estorno_falhou': 'Falha na devolução do pagamento',
  'pagamento.estorno_solicitado': 'Devolução do pagamento pedida',
  'pedido.cancelado': 'Pedido cancelado',
  'produto.arquivado': 'Produto arquivado',
  'tema.publicado': 'Aparência publicada',
  'tema.rascunho_salvo': 'Rascunho da aparência salvo',
  'tema.versao_restaurada': 'Versão anterior da aparência restaurada',
};

/** Área da tela pela primeira parte da rota, depois de `/painel/`. */
const AREAS = new Map([
  ['produtos', 'Produtos'],
  ['variacoes', 'Produtos'],
  ['imagens', 'Produtos'],
  ['categorias', 'Categorias'],
  ['opcoes', 'Opções'],
  ['estoque', 'Estoque'],
  ['pedidos', 'Pedidos'],
  ['tema', 'Aparência'],
  ['aparencia', 'Aparência'],
  ['frete', 'Dados de envio'],
  ['integracoes', 'Integrações'],
  ['loja', 'Dados da loja'],
]);

/** `POST` que só consulta: sem texto próprio, pareceria uma mudança. */
const CONSULTAS = new Map([
  ['POST /painel/pedidos/:id/envio/opcoes', 'Consulta das opções de envio de um pedido'],
  ['POST /painel/pedidos/:id/envio/impressao', 'Impressão da etiqueta de um pedido'],
]);

/** Alteração da equipe: a área sai da rota gravada em `alvo`, que nunca aparece na tela. */
function textoDaAlteracao(alvo: string | null): string {
  const consulta = CONSULTAS.get(alvo ?? '');
  if (consulta) return consulta;
  const area = AREAS.get(/^[A-Z]+ \/painel\/([a-z-]+)/.exec(alvo ?? '')?.[1] ?? '');
  return area ? `Alteração em ${area}` : TEXTO_PADRAO;
}

export function textoDoRegistro({
  acao,
  alvo,
}: Pick<RegistroAuditoriaResposta, 'acao' | 'alvo'>): string {
  if (acao === 'acesso_assistido.alteracao') return textoDaAlteracao(alvo);
  // `hasOwn`: uma ação antiga ou desconhecida não pode achar algo do protótipo.
  return Object.hasOwn(TEXTO_ACAO, acao) ? TEXTO_ACAO[acao as AcaoHistoricoLoja] : TEXTO_PADRAO;
}

export function quemFez({
  autor,
  autorNome,
}: Pick<RegistroAuditoriaResposta, 'autor' | 'autorNome'>): string {
  if (autor !== 'lojista') return ROTULO_AUTOR[autor];
  return autorNome ?? 'Pessoa sem acesso à loja hoje';
}

const DESTINOS = {
  pedido: { caminho: '/pedidos/detalhe', rotulo: 'Ver pedido' },
  produto: { caminho: '/produtos/editar', rotulo: 'Ver produto' },
} as const;

/** Link só para pedido e produto, do `alvo` ou, nas alterações da equipe, do id da rota. */
export function linkDoRegistro({
  acao,
  alvo,
  dados,
}: Pick<RegistroAuditoriaResposta, 'acao' | 'alvo' | 'dados'>): {
  href: string;
  rotulo: string;
} | null {
  let tipo: string | undefined;
  let id: unknown;
  if (acao === 'acesso_assistido.alteracao') {
    tipo = /^[A-Z]+ \/painel\/(pedido|produto)s\/:id(?:\/|$)/.exec(alvo ?? '')?.[1];
    id = dados.recurso;
  } else {
    [, tipo, id] = /^(pedido|produto):(.+)$/.exec(alvo ?? '') ?? [];
  }
  if ((tipo !== 'pedido' && tipo !== 'produto') || !z.uuid().safeParse(id).success) return null;
  const { caminho, rotulo } = DESTINOS[tipo];
  return { href: `${caminho}?id=${String(id)}`, rotulo };
}
