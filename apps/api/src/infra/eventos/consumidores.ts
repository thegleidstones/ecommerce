import type { DadosJobEvento } from '../filas/filas.js';

/**
 * Consumidor de eventos do outbox. Roda já no contexto da loja do evento (executarJobDaLoja).
 * Regras (decisão 0006): idempotente e guardado pelo estado (o mesmo evento pode chegar de novo, e
 * a ordem entre eventos não é garantida); só ids nos dados, relendo o resto sob RLS.
 */
export interface ConsumidorEvento {
  /** Nome curto, para os logs. */
  readonly nome: string;
  /** Tipos exatos que o consumidor trata (ex.: 'produto.atualizado'). */
  readonly tipos: readonly string[];
  tratar(evento: DadosJobEvento): Promise<void>;
}

/** Lista dos consumidores do worker (montada no EventosWorkerModule). */
export const CONSUMIDORES_EVENTOS = Symbol('CONSUMIDORES_EVENTOS');

/**
 * Entrega o evento a todos os consumidores do tipo, em sequência. Tipo sem consumidor: nada a fazer
 * (o job conclui). Erro de qualquer consumidor faz o job inteiro tentar de novo: por isso todos são
 * idempotentes.
 */
export async function despachar(
  consumidores: readonly ConsumidorEvento[],
  evento: DadosJobEvento,
): Promise<string[]> {
  const atendidos: string[] = [];
  for (const consumidor of consumidores) {
    if (!consumidor.tipos.includes(evento.tipo)) continue;
    await consumidor.tratar(evento);
    atendidos.push(consumidor.nome);
  }
  return atendidos;
}
