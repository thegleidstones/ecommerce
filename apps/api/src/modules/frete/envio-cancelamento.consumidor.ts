import { Injectable, Logger } from '@nestjs/common';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import { dadosEventoEnvioSchema } from './envio-solicitado.consumidor.js';
import { EVENTO_ENVIO_CANCELAMENTO } from './envios.js';
import { type DesfechoEnvio, EnviosService } from './envios.service.js';

/**
 * Cancela as etiquetas pagas (`envio.cancelamento_solicitado`; etapa 5, fatia 8d). Guardado pelo
 * estado e pela marca no EnviosService. A loja vem do contexto do job, nunca dos dados.
 */
@Injectable()
export class EnvioCancelamentoConsumidor implements ConsumidorEvento {
  readonly nome = 'envio-cancelamento';
  readonly tipos: readonly string[] = [EVENTO_ENVIO_CANCELAMENTO];
  private readonly logger = new Logger(EnvioCancelamentoConsumidor.name);

  constructor(private readonly envios: EnviosService) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    await this.cancelar(evento);
  }

  /** Igual a tratar, devolvendo o desfecho (testes). */
  async cancelar(evento: DadosJobEvento): Promise<DesfechoEnvio> {
    const dados = dadosEventoEnvioSchema.safeParse(evento.dados);
    if (!dados.success || dados.data.envioId !== evento.agregadoId) {
      this.logger.warn({ eventoId: evento.eventoId }, 'cancelamento de etiqueta malformado');
      return 'ignorado';
    }
    return this.envios.processarCancelamento(dados.data.envioId, dados.data.marca);
  }
}
