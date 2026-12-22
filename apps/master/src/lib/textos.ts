import type {
  MotivoAcessoAssistido,
  MotivoSuspensao,
  PapelEquipe,
  StatusLoja,
} from '@ecommerce/contratos';

export const ROTULO_PAPEL: Record<PapelEquipe, string> = {
  administrador: 'Administrador',
  suporte: 'Suporte',
  financeiro: 'Financeiro',
  somente_leitura: 'Somente leitura',
};

export const ROTULO_STATUS_LOJA: Record<StatusLoja, string> = {
  pendente: 'Pendente',
  ativa: 'Ativa',
  suspensa: 'Suspensa',
};

export const ROTULO_MOTIVO_SUSPENSAO: Record<MotivoSuspensao, string> = {
  falta_pagamento: 'Falta de pagamento',
  violacao_termos: 'Violação dos termos',
  suspeita_fraude: 'Suspeita de fraude',
  pedido_lojista: 'Pedido do lojista',
  outro: 'Outro',
};

export const ROTULO_MOTIVO_ACESSO: Record<MotivoAcessoAssistido, string> = {
  chamado: 'Chamado de suporte',
  configuracao: 'Ajuda com a configuração',
  investigacao: 'Investigação de um problema',
  pedido_lojista: 'Pedido do lojista',
  outro: 'Outro',
};

export const CLASSE_STATUS_LOJA: Record<StatusLoja, string> = {
  pendente: 'etiqueta etiqueta-alerta',
  ativa: 'etiqueta etiqueta-sucesso',
  suspensa: 'etiqueta etiqueta-alerta',
};
