import type {
  OrigemMercadoria,
  OrigemMovimentacao,
  PapelLojista,
  PendenciaFiscal,
  PendenciaPublicacao,
  StatusImagem,
  StatusLoja,
  StatusProduto,
  TipoMovimentacao,
  ValorDaVariacao,
} from '@ecommerce/contratos';

export const ROTULO_STATUS_PRODUTO: Record<StatusProduto, string> = {
  rascunho: 'Rascunho',
  ativo: 'Publicado',
  arquivado: 'Arquivado',
};

export const ROTULO_PENDENCIA_FISCAL: Record<PendenciaFiscal, string> = {
  ncm: 'NCM',
  origem: 'origem da mercadoria',
  cfop: 'CFOP padrão',
  cst_csosn: 'CST/CSOSN',
};

export const ROTULO_PENDENCIA_PUBLICACAO: Record<PendenciaPublicacao, string> = {
  variacao_ativa: 'Deixe pelo menos uma variação ativa.',
  preco: 'Toda variação ativa precisa de preço maior que zero.',
  peso: 'Toda variação ativa precisa de peso.',
  dimensoes: 'Toda variação ativa precisa de altura, largura e comprimento.',
};

export const ROTULO_ORIGEM: Record<OrigemMercadoria, string> = {
  '0': '0 - Nacional',
  '1': '1 - Estrangeira, importação direta',
  '2': '2 - Estrangeira, adquirida no mercado interno',
  '3': '3 - Nacional, conteúdo de importação acima de 40% e até 70%',
  '4': '4 - Nacional, produzida conforme processos produtivos básicos',
  '5': '5 - Nacional, conteúdo de importação até 40%',
  '6': '6 - Estrangeira, importação direta, sem similar nacional (CAMEX)',
  '7': '7 - Estrangeira, mercado interno, sem similar nacional (CAMEX)',
  '8': '8 - Nacional, conteúdo de importação acima de 70%',
};

export const ROTULO_STATUS_IMAGEM: Record<StatusImagem, string> = {
  enviando: 'Enviando',
  processando: 'Processando',
  pronta: 'Pronta',
  falhou: 'Falhou',
};

export const ROTULO_TIPO_MOVIMENTACAO: Record<TipoMovimentacao, string> = {
  entrada: 'Entrada',
  saida: 'Saída',
  ajuste: 'Ajuste',
  reserva: 'Reserva',
  liberacao: 'Liberação',
  baixa: 'Baixa',
};

export const ROTULO_ORIGEM_MOVIMENTACAO: Record<OrigemMovimentacao, string> = {
  painel: 'Painel',
  cadastro: 'Cadastro',
  pedido: 'Pedido',
  sistema: 'Sistema',
};

export const ROTULO_PAPEL: Record<PapelLojista, string> = {
  dono: 'Dono',
  gerente: 'Gerente',
  operador: 'Operador',
  somente_leitura: 'Somente leitura',
};

export const ROTULO_STATUS_LOJA: Record<StatusLoja, string> = {
  pendente: 'Pendente',
  ativa: 'Ativa',
  suspensa: 'Suspensa',
};

/** "M / Azul", ou "Única" para a variação sem opções. */
export function nomeDaVariacao(valores: readonly ValorDaVariacao[]): string {
  return valores.length === 0 ? 'Única' : valores.map((v) => v.valor).join(' / ');
}

export function listarComE(itens: readonly string[]): string {
  if (itens.length <= 1) return itens.join('');
  return `${itens.slice(0, -1).join(', ')} e ${itens.at(-1)}`;
}
