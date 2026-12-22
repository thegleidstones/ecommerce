import type {
  AmbienteIntegracao,
  CoresTema,
  EmailProblema,
  FonteTema,
  MODELOS_CABECALHO,
  MODELOS_RODAPE,
  RaioBordaTema,
  MetodoPagamento,
  OrigemMercadoria,
  OrigemMovimentacao,
  PapelLojista,
  PendenciaFiscal,
  PendenciaPublicacao,
  StatusImagem,
  StatusConexao,
  StatusLoja,
  StatusPagamento,
  StatusPedido,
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

export const ROTULO_STATUS_PEDIDO: Record<StatusPedido, string> = {
  aguardando_pagamento: 'Aguardando pagamento',
  pago: 'Pago',
  expirado: 'Expirado',
  cancelado: 'Cancelado',
};

/** Classe do selo de status na lista e no detalhe. */
export const CLASSE_STATUS_PEDIDO: Record<StatusPedido, string> = {
  aguardando_pagamento: 'etiqueta etiqueta-alerta',
  pago: 'etiqueta etiqueta-sucesso',
  expirado: 'etiqueta',
  cancelado: 'etiqueta',
};

export const ROTULO_METODO_PAGAMENTO: Record<MetodoPagamento, string> = {
  pix: 'Pix',
  cartao: 'Cartão',
};

export const ROTULO_STATUS_PAGAMENTO: Record<StatusPagamento, string> = {
  pendente: 'Pendente',
  aprovado: 'Aprovado',
  recusado: 'Recusado',
  cancelado: 'Cancelado',
  estornado: 'Estornado',
};

/** Aviso do provedor sobre o e-mail do cliente (etapa 6, fatia 2c). */
export const AVISO_EMAIL_PROBLEMA: Record<EmailProblema, { titulo: string; texto: string }> = {
  devolvido: {
    titulo: 'O e-mail do cliente voltou.',
    texto: 'O endereço pode estar errado. Fale com o cliente pelo telefone.',
  },
  reclamado: {
    titulo: 'O cliente marcou nosso e-mail como spam.',
    texto: 'Ele não recebe mais os avisos do pedido. Fale com o cliente pelo telefone.',
  },
  // Sem a causa: o bloqueio pode ter vindo de outra loja.
  bloqueado: {
    titulo: 'Este endereço não recebe nossos e-mails.',
    texto: 'Os avisos do pedido não chegam ao cliente. Fale com ele pelo telefone.',
  },
};

export const ROTULO_FONTE_TEMA: Record<FonteTema, string> = {
  sistema: 'Padrão do aparelho',
  inter: 'Inter',
  montserrat: 'Montserrat',
  poppins: 'Poppins',
  lora: 'Lora (serifada)',
  playfair: 'Playfair Display (serifada)',
};

export const ROTULO_RAIO_BORDA: Record<RaioBordaTema, string> = {
  reto: 'Reta',
  suave: 'Suave',
  arredondado: 'Arredondada',
};

export const ROTULO_CABECALHO: Record<(typeof MODELOS_CABECALHO)[number], string> = {
  classico: 'Clássico: logo à esquerda, menu à direita',
  centralizado: 'Centralizado: logo no meio, menu embaixo',
  minimo: 'Mínimo: só o logo e o carrinho',
};

export const ROTULO_RODAPE: Record<(typeof MODELOS_RODAPE)[number], string> = {
  simples: 'Simples: uma linha com os links',
  colunas: 'Colunas: links agrupados',
  minimo: 'Mínimo: só o nome da loja',
};

export const ROTULO_COR_TEMA: Record<keyof CoresTema, string> = {
  fundo: 'Fundo das páginas',
  texto: 'Texto',
  primaria: 'Cor principal (botões e links)',
  textoSobrePrimaria: 'Texto dos botões',
};

export const ROTULO_STATUS_CONEXAO: Record<StatusConexao, string> = {
  nao_testada: 'Não testada',
  ok: 'Conexão ok',
  falhou: 'Falhou',
};

export const ROTULO_AMBIENTE_INTEGRACAO: Record<AmbienteIntegracao, string> = {
  sandbox: 'Teste (sandbox)',
  producao: 'Produção',
};
