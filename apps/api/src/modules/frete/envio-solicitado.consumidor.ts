import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import { EVENTO_ENVIO_SOLICITADO } from './envios.js';
import { type DesfechoEnvio, EnviosService } from './envios.service.js';

export const dadosEventoEnvioSchema = z.object({
  envioId: z.uuid(),
  marca: z.string().min(1).max(64),
});

/**
 * Compra e gera as etiquetas pedidas pelo lojista (`envio.solicitado`; etapa 5, fatia 8d).
 * Guardado pelo estado e pela marca no EnviosService: evento repetido ou fora de ordem não compra de
 * novo. A loja vem do contexto do job, nunca dos dados.
 */
@Injectable()
export class EnvioSolicitadoConsumidor implements ConsumidorEvento {
  readonly nome = 'envio-solicitado';
  readonly tipos: readonly string[] = [EVENTO_ENVIO_SOLICITADO];
  private readonly logger = new Logger(EnvioSolicitadoConsumidor.name);

  constructor(private readonly envios: EnviosService) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    await this.comprar(evento);
  }

  /** Igual a tratar, devolvendo o desfecho (testes). */
  async comprar(evento: DadosJobEvento): Promise<DesfechoEnvio> {
    const dados = dadosEventoEnvioSchema.safeParse(evento.dados);
    if (!dados.success || dados.data.envioId !== evento.agregadoId) {
      this.logger.warn({ eventoId: evento.eventoId }, 'pedido de etiqueta malformado');
      return 'ignorado';
    }
    return this.envios.processar(dados.data.envioId, dados.data.marca);
  }
}
