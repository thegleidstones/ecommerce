import type { EstadoEnvio } from '@ecommerce/contratos';
import { and, eq, sql } from 'drizzle-orm';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { envios } from '../../infra/banco/schema/index.js';
import { EVENTO_ENVIO_ENTREGUE, EVENTO_ENVIO_POSTADO } from './envios.js';

/**
 * Postagem ou entrega que acabou de ser gravada no envio (etapa 6, fatia 2a): marca quando soubemos
 * e grava o evento, na transação que mudou o estado. Outros estados não fazem nada. Repetir o mesmo
 * fato não muda a data nem duplica o evento. Todo ponto que pode deixar o envio nesses estados chama.
 */
export async function registrarEntrega(
  tx: Transacao,
  envio: { tenantId: string; envioId: string; pedidoId: string; estado: EstadoEnvio },
): Promise<void> {
  const { tenantId, envioId, pedidoId, estado } = envio;
  if (estado !== 'postado' && estado !== 'entregue') return;
  await tx
    .update(envios)
    .set(
      estado === 'postado'
        ? { postadoEm: sql`coalesce(${envios.postadoEm}, now())` }
        : { entregueEm: sql`coalesce(${envios.entregueEm}, now())` },
    )
    .where(and(eq(envios.tenantId, tenantId), eq(envios.id, envioId)));
  const tipo = estado === 'postado' ? EVENTO_ENVIO_POSTADO : EVENTO_ENVIO_ENTREGUE;
  await gravarEventoOutbox(tx, {
    tenantId,
    tipo,
    agregadoId: envioId,
    dados: { envioId, pedidoId },
    chaveIdempotencia: `${tipo}:${envioId}`,
  });
}
