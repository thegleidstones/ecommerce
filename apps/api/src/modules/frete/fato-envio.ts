import type { EstadoEnvio } from '@ecommerce/contratos';
import { and, eq, sql } from 'drizzle-orm';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { envios } from '../../infra/banco/schema/index.js';
import {
  EVENTO_ENVIO_ENTREGUE,
  EVENTO_ENVIO_FALHOU,
  EVENTO_ENVIO_NAO_ENTREGUE,
  EVENTO_ENVIO_POSTADO,
} from './envios.js';

const EVENTO_DO_ESTADO: Partial<Record<EstadoEnvio, string>> = {
  postado: EVENTO_ENVIO_POSTADO,
  entregue: EVENTO_ENVIO_ENTREGUE,
  nao_entregue: EVENTO_ENVIO_NAO_ENTREGUE,
  falhou: EVENTO_ENVIO_FALHOU,
};

/**
 * Postagem, entrega, não entrega ou falha que acabou de ser gravada no envio (etapa 6, fatias 2a e
 * 4b): grava o evento, na transação que mudou o estado, e na postagem e na entrega marca quando
 * soubemos. Outros estados não fazem nada. Repetir o mesmo fato não muda a data nem duplica o
 * evento. A falha conta por pedido de compra: tentar de novo e falhar gera outro evento, e um
 * cancelamento recusado que volta a `falhou` não. A falha vista no rastreio (`canceladaPorFora`) é
 * outro fato, mesmo que aquela compra já tenha falhado antes. Todo ponto que pode deixar o envio
 * nesses estados chama.
 */
export async function registrarFatoEnvio(
  tx: Transacao,
  envio: {
    tenantId: string;
    envioId: string;
    pedidoId: string;
    estado: EstadoEnvio;
    canceladaPorFora?: boolean;
  },
): Promise<void> {
  const { tenantId, envioId, pedidoId, estado } = envio;
  const tipo = EVENTO_DO_ESTADO[estado];
  if (!tipo) return;
  const doEnvio = and(eq(envios.tenantId, tenantId), eq(envios.id, envioId));
  let chaveIdempotencia = `${tipo}:${envioId}`;
  if (estado === 'falhou') {
    const [lido] = await tx
      .select({ marca: sql<string>`${envios.solicitadoEm}::text` })
      .from(envios)
      .where(doEnvio);
    chaveIdempotencia += `:${lido!.marca}${envio.canceladaPorFora ? ':cancelada' : ''}`;
  } else if (estado !== 'nao_entregue') {
    await tx
      .update(envios)
      .set(
        estado === 'postado'
          ? { postadoEm: sql`coalesce(${envios.postadoEm}, now())` }
          : { entregueEm: sql`coalesce(${envios.entregueEm}, now())` },
      )
      .where(doEnvio);
  }
  await gravarEventoOutbox(tx, {
    tenantId,
    tipo,
    agregadoId: envioId,
    dados: { envioId, pedidoId },
    chaveIdempotencia,
  });
}
