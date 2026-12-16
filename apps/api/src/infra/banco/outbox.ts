import { outboxEventos } from './schema/index.js';
import type { Transacao } from './transacao.js';

export interface EventoOutbox {
  tenantId: string;
  /** Ex.: produto.atualizado, estoque.alterado. */
  tipo: string;
  agregadoId: string;
  /** Só ids e valores pequenos, nunca objetos grandes nem dado pessoal. */
  dados: Record<string, unknown>;
  /** Determinística: repetir o mesmo fato não duplica o evento. */
  chaveIdempotencia: string;
}

/**
 * Grava o evento na MESMA transação do dado (seção 9). Chave repetida é ignorada (idempotente).
 * Quem publica é o PublicadorOutbox (papel "sistema", no worker; decisão 0006).
 */
export async function gravarEventoOutbox(tx: Transacao, evento: EventoOutbox): Promise<void> {
  await tx
    .insert(outboxEventos)
    .values(evento)
    .onConflictDoNothing({ target: [outboxEventos.tenantId, outboxEventos.chaveIdempotencia] });
}
