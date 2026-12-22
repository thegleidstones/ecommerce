import { z } from 'zod';

/** Papéis da equipe da plataforma (painel Master). */
export const papelEquipeSchema = z.enum([
  'administrador',
  'suporte',
  'financeiro',
  'somente_leitura',
]);
export type PapelEquipe = z.infer<typeof papelEquipeSchema>;

/** Papéis de quem trabalha numa loja (painel do lojista). O vínculo é por loja. */
export const papelLojistaSchema = z.enum(['dono', 'gerente', 'operador', 'somente_leitura']);
export type PapelLojista = z.infer<typeof papelLojistaSchema>;

/**
 * `lojas.documento.ler`: ver o CPF completo do lojista (GET /master/lojas/:id/documento).
 * Separada de `lojas.ler` por minimização da LGPD: as demais respostas trazem o documento mascarado.
 * `lojas.suspender`: suspender e reativar uma loja (etapa 7, fatia 2). Só o administrador.
 * `lojas.convidar_dono`: gerar novo link para o dono definir a primeira senha.
 * `lojas.acessar`: usar o painel de uma loja pelo acesso assistido (etapa 7, fatia 5a), com o que o
 * dono pode, inclusive mexer em dinheiro. Administrador e suporte.
 * `equipe.gerir`: ver e alterar a equipe do Master (etapa 7, fatia 3). Só o administrador.
 * `eventos.reenviar`: ver os eventos que falharam e mandá-los de volta à fila (etapa 7, fatia 4).
 * `eventos.descartar`: tirar da lista um evento, que não será mais processado. Só o administrador.
 */
export const permissoesEquipe = [
  'lojas.ler',
  'lojas.cadastrar',
  'lojas.ativar',
  'lojas.suspender',
  'lojas.documento.ler',
  'lojas.convidar_dono',
  'lojas.acessar',
  'equipe.gerir',
  'eventos.reenviar',
  'eventos.descartar',
] as const;
export type PermissaoEquipe = (typeof permissoesEquipe)[number];

/**
 * `catalogo.ler`: produtos, variações, opções, categorias, imagens e saldos.
 * `catalogo.editar`: criar e alterar o catálogo (inclui preços e imagens).
 * `estoque.ajustar`: alterar saldo (gera movimentação imutável).
 * `aparencia.editar`: salvar o rascunho do tema e publicá-lo (ler o tema vem com `loja.ler`).
 * `pedidos.ler`: lista e detalhe dos pedidos, com nome, contato e endereço do cliente (CPF sempre
 * mascarado). Todos os papéis: o operador precisa do endereço para enviar (decisão 0007).
 * `integracoes.gerir`: conectar, testar, ativar e desativar integrações (gateway de pagamento) e
 * ver o estado delas. Só o dono: define para onde vai o dinheiro da loja (decisão 0008).
 * `pagamentos.estornar`: devolver ao comprador o dinheiro de um pagamento divergente (etapa 5,
 * fatia 5a). Só o dono, pelo mesmo motivo: mexe no dinheiro da loja.
 * `envios.gerir`: comprar, imprimir e cancelar a etiqueta de envio de um pedido (etapa 5, fatia 8d).
 * Dono e gerente: gasta o saldo da carteira da loja no provedor de frete, mas é rotina da expedição.
 * O operador só vê o envio no detalhe do pedido (`pedidos.ler`).
 * `pedidos.cancelar`: cancelar um pedido pago, com a devolução do valor ao comprador e a volta dos
 * itens ao estoque (etapa 5, fatia 9a). Dono e gerente; se a devolução falhar, só o dono tenta de novo.
 * `loja.editar`: alterar o e-mail de contato público da loja (etapa 6, fatia 2b). Dono e gerente.
 * `avisos.receber`: receber por e-mail os avisos da loja, como pedido pago e contestação (etapa 6,
 * fatia 4a) e escolher os que dá para desligar (fatia 4c). Dono e gerente.
 */
export const permissoesLojista = [
  'loja.ler',
  'auditoria.ler',
  'catalogo.ler',
  'catalogo.editar',
  'estoque.ajustar',
  'aparencia.editar',
  'pedidos.ler',
  'integracoes.gerir',
  'pagamentos.estornar',
  'envios.gerir',
  'pedidos.cancelar',
  'loja.editar',
  'avisos.receber',
] as const;
export type PermissaoLojista = (typeof permissoesLojista)[number];

/** Papéis fixos: o banco guarda só o papel; o que cada um pode fazer fica aqui. */
export const PERMISSOES_POR_PAPEL_EQUIPE: Readonly<
  Record<PapelEquipe, readonly PermissaoEquipe[]>
> = {
  administrador: [
    'lojas.ler',
    'lojas.cadastrar',
    'lojas.ativar',
    'lojas.suspender',
    'lojas.documento.ler',
    'lojas.convidar_dono',
    'lojas.acessar',
    'equipe.gerir',
    'eventos.reenviar',
    'eventos.descartar',
  ],
  suporte: ['lojas.ler', 'lojas.acessar', 'eventos.reenviar'],
  financeiro: ['lojas.ler', 'lojas.documento.ler'],
  somente_leitura: ['lojas.ler'],
};

export const PERMISSOES_POR_PAPEL_LOJISTA: Readonly<
  Record<PapelLojista, readonly PermissaoLojista[]>
> = {
  dono: [
    'loja.ler',
    'auditoria.ler',
    'catalogo.ler',
    'catalogo.editar',
    'estoque.ajustar',
    'aparencia.editar',
    'pedidos.ler',
    'integracoes.gerir',
    'pagamentos.estornar',
    'envios.gerir',
    'pedidos.cancelar',
    'loja.editar',
    'avisos.receber',
  ],
  gerente: [
    'loja.ler',
    'auditoria.ler',
    'catalogo.ler',
    'catalogo.editar',
    'estoque.ajustar',
    'aparencia.editar',
    'pedidos.ler',
    'envios.gerir',
    'pedidos.cancelar',
    'loja.editar',
    'avisos.receber',
  ],
  operador: ['loja.ler', 'catalogo.ler', 'catalogo.editar', 'estoque.ajustar', 'pedidos.ler'],
  somente_leitura: ['loja.ler', 'catalogo.ler', 'pedidos.ler'],
};

/**
 * O que a equipe pode no painel de uma loja, no acesso assistido: tudo o que o dono pode, menos
 * `avisos.receber`, que é preferência pessoal dele.
 */
export const PERMISSOES_ACESSO_ASSISTIDO: readonly PermissaoLojista[] =
  PERMISSOES_POR_PAPEL_LOJISTA.dono.filter((permissao) => permissao !== 'avisos.receber');

export function equipePode(papel: PapelEquipe, permissao: PermissaoEquipe): boolean {
  return PERMISSOES_POR_PAPEL_EQUIPE[papel].includes(permissao);
}

export function lojistaPode(papel: PapelLojista, permissao: PermissaoLojista): boolean {
  return PERMISSOES_POR_PAPEL_LOJISTA[papel].includes(permissao);
}
