import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import { EVENTO_ENVIO_RASTREIO } from './envios.js';
import { type DesfechoRastreio, RastreioEnviosService } from './rastreio-envios.service.js';

const dadosEventoRastreioSchema = z.object({ envioId: z.uuid() });

/**
 * Atualiza o envio avisado pelo webhook de rastreio (`envio.rastreio_notificado`; etapa 5, fatia
 * 8e). O evento só diz qual envio consultar: repetido ou fora de ordem, o estado só avança. A loja
 * vem do contexto do job, nunca dos dados.
 */
@Injectable()
export class EnvioRastreioConsumidor implements ConsumidorEvento {
  readonly nome = 'envio-rastreio';
  readonly tipos: readonly string[] = [EVENTO_ENVIO_RASTREIO];
  private readonly logger = new Logger(EnvioRastreioConsumidor.name);

  constructor(private readonly rastreio: RastreioEnviosService) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    await this.rastrear(evento);
  }

  /** Igual a tratar, devolvendo o desfecho (testes). */
  async rastrear(evento: DadosJobEvento): Promise<DesfechoRastreio> {
    const dados = dadosEventoRastreioSchema.safeParse(evento.dados);
    if (!dados.success || dados.data.envioId !== evento.agregadoId) {
      this.logger.warn({ eventoId: evento.eventoId }, 'aviso de rastreio malformado');
      return 'ignorado';
    }
    return this.rastreio.rastrear(dados.data.envioId);
  }
}
