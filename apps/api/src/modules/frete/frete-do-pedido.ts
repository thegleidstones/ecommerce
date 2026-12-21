import { z } from 'zod';

/**
 * Um volume da cotação (como o provedor montou os pacotes): medidas em cm, peso em kg, valor
 * declarado e os produtos (id da variação) dentro dele. Usado pela etiqueta (fatia 8d).
 */
export const volumeFreteSchema = z.object({
  alturaCm: z.number().min(0),
  larguraCm: z.number().min(0),
  comprimentoCm: z.number().min(0),
  pesoKg: z.number().min(0),
  valorDeclaradoCentavos: z.int().min(0),
  produtos: z
    .array(z.object({ id: z.string().min(1).max(64), quantidade: z.int().min(1) }))
    .max(200),
});
export type VolumeFrete = z.infer<typeof volumeFreteSchema>;

/**
 * Foto do frete escolhido, gravada no pedido (`pedidos.frete`; etapa 5, fatia 8c). Interna à API:
 * ninguém lê antes da etiqueta (8d). Nula nos pedidos de antes da 8c. Sem dado pessoal.
 */
export const freteDoPedidoSchema = z.object({
  provedor: z.string().min(1).max(32),
  /** Id do serviço no provedor (ou `contingencia`). */
  servicoId: z.string().min(1).max(64),
  nome: z.string().max(200),
  transportadora: z.string().max(200).nullable(),
  /** Já com os dias para postar. */
  prazoDias: z.int().min(0),
  /** Cobrado pelo valor de contingência da loja: o provedor estava fora do ar. */
  contingencia: z.boolean(),
  volumes: z.array(volumeFreteSchema),
});
export type FreteDoPedido = z.infer<typeof freteDoPedidoSchema>;
