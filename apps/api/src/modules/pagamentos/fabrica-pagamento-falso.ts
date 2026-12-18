import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  adaptadoresFalsosPermitidos,
  CONFIGURACAO,
  type Configuracao,
} from '../../config/configuracao.js';
import type { FabricaProvedorPagamento } from './fabricas-pagamento.js';
import { ProvedorPagamentoFalso } from './provedor-pagamento-falso.js';
import type { ProvedorPagamento } from './provedor-pagamento.js';

/**
 * Fábrica do pagamento falso: sem credencial, a mesma instância para todas as lojas (o falso lê a
 * loja do contexto). Só disponível fora de produção ou com PERMITIR_ADAPTADORES_FALSOS=sim.
 */
@Injectable()
export class FabricaPagamentoFalso implements FabricaProvedorPagamento {
  readonly nome = 'falso' as const;
  readonly semCredenciais = true;
  readonly metodosSuportados = ['pix', 'cartao'] as const;
  readonly disponivel: boolean;

  constructor(
    @Inject(CONFIGURACAO) config: Configuracao,
    private readonly falso: ProvedorPagamentoFalso,
  ) {
    this.disponivel = adaptadoresFalsosPermitidos(config);
    if (this.disponivel && config.NODE_ENV === 'production') {
      // Só com PERMITIR_ADAPTADORES_FALSOS=sim (compose local de réplicas).
      new Logger(FabricaPagamentoFalso.name).warn(
        'pagamento falso em produção (PERMITIR_ADAPTADORES_FALSOS=sim): nunca com lojas reais',
      );
    }
  }

  montar(): ProvedorPagamento {
    return this.falso;
  }
}
