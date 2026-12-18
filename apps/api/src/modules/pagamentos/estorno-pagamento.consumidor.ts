import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import { EVENTO_ESTORNO_SOLICITADO } from './estorno-pagamento.js';
import {
  type DesfechoEstornoPagamento,
  EstornoPagamentoService,
} from './estorno-pagamento.service.js';

const dadosEstornoSchema = z.object({ pagamentoId: z.uuid(), marca: z.string().min(1).max(64) });

/**
 * Pede ao provedor o estorno solicitado pelo dono (`pagamento.estorno_solicitado`; etapa 5, fatia
 * 5a). Guardado pelo estado no EstornoPagamentoService: evento repetido ou fora de ordem não pede
 * um segundo estorno. A loja vem do contexto do job, nunca dos dados.
 */
@Injectable()
export class EstornoPagamentoConsumidor implements ConsumidorEvento {
  readonly nome = 'estorno-pagamento';
  readonly tipos: readonly string[] = [EVENTO_ESTORNO_SOLICITADO];
  private readonly logger = new Logger(EstornoPagamentoConsumidor.name);

  constructor(private readonly estornos: EstornoPagamentoService) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    await this.estornar(evento);
  }

  /** Igual a tratar, devolvendo o desfecho (testes). */
  async estornar(evento: DadosJobEvento): Promise<DesfechoEstornoPagamento> {
    const dados = dadosEstornoSchema.safeParse(evento.dados);
    if (!dados.success || dados.data.pagamentoId !== evento.agregadoId) {
      this.logger.warn({ eventoId: evento.eventoId }, 'pedido de estorno malformado');
      return 'ignorado';
    }
    return this.estornos.processar(dados.data.pagamentoId, dados.data.marca);
  }
}
