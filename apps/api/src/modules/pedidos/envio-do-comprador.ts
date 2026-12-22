import { envioCompradorSchema, type EnvioComprador, urlRastreio } from '@ecommerce/contratos';
import { and, asc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { envioEtiquetas, envios } from '../../infra/banco/schema/index.js';

/**
 * Entrega vista pelo comprador (etapa 5, fatia 8e), na página do pedido e nos e-mails: só depois da
 * postagem, e só a situação, a transportadora e os códigos. No máximo um envio vigente por pedido
 * (envios_pedido_vigente_key).
 */
export async function envioDoComprador(
  tx: Transacao,
  tenantId: string,
  pedidoId: string,
): Promise<EnvioComprador | null> {
  const [envio] = await tx
    .select({ id: envios.id, estado: envios.estado, transportadora: envios.transportadora })
    .from(envios)
    .where(
      and(
        eq(envios.tenantId, tenantId),
        eq(envios.pedidoId, pedidoId),
        inArray(envios.estado, envioCompradorSchema.shape.situacao.options),
      ),
    );
  if (!envio) return null;
  const etiquetas = await tx
    .select({ rastreio: envioEtiquetas.rastreio })
    .from(envioEtiquetas)
    .where(
      and(
        eq(envioEtiquetas.tenantId, tenantId),
        eq(envioEtiquetas.envioId, envio.id),
        ne(envioEtiquetas.estado, 'cancelada'),
        isNotNull(envioEtiquetas.rastreio),
      ),
    )
    .orderBy(asc(envioEtiquetas.volume));
  return {
    situacao: envioCompradorSchema.shape.situacao.parse(envio.estado),
    transportadora: envio.transportadora,
    rastreios: etiquetas.flatMap(({ rastreio: codigo }) => {
      const url = codigo ? urlRastreio(codigo) : null;
      return codigo && url ? [{ codigo, url }] : [];
    }),
  };
}
