export const MOTIVO_DESCONHECIDO = 'desconhecido';

/** Códigos que os consumidores já gravam prontos (UnrecoverableError). */
const CODIFICADO = /^(?:provedor_pagamento|webhook_falso):[a-z][a-z0-9_]{0,63}$/;

/** Resumo de `erroSaneado`: nome do erro, código (SQLSTATE ou do Node) e restrição do banco. */
const RESUMO =
  /^tipo=([A-Za-z][A-Za-z0-9]{0,63})(?: codigo=([0-9A-Z]{5}|[A-Z][A-Z0-9_]{2,39}))?(?: restricao=([a-z][a-z0-9_]{0,62}))?$/;

/**
 * Código do motivo da falha, a partir do `failedReason` do job. Só passam os formatos conhecidos: a
 * mensagem de um erro pode trazer dado pessoal, e nenhum texto livre chega à tela.
 */
export function motivoDoEvento(falha: string | null | undefined): string {
  if (!falha) return MOTIVO_DESCONHECIDO;
  if (falha === 'evento inválido') return 'evento_invalido';
  if (CODIFICADO.test(falha)) return falha;
  const resumo = RESUMO.exec(falha);
  if (!resumo) return MOTIVO_DESCONHECIDO;
  return ['erro', ...resumo.slice(1).filter(Boolean)].join(':');
}
