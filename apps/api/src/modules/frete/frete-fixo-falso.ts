import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  adaptadoresFalsosPermitidos,
  CONFIGURACAO,
  type Configuracao,
} from '../../config/configuracao.js';
import type { FabricaProvedorFrete } from './fabricas-frete.js';
import type { OpcaoCotada, ProvedorFrete } from './provedor-frete.js';

/**
 * Frete de teste: um valor fixo para qualquer CEP (FRETE_FIXO_CENTAVOS). Sem credencial nem estado:
 * a fábrica é o próprio adaptador. Só fora de produção ou com PERMITIR_ADAPTADORES_FALSOS=sim.
 */
@Injectable()
export class FreteFixoFalso implements ProvedorFrete, FabricaProvedorFrete {
  readonly nome = 'falso' as const;
  readonly semCredenciais = true;
  readonly cotacaoDisponivel = true;
  readonly exigeRemetente = false;
  readonly disponivel: boolean;

  constructor(
    @Inject(CONFIGURACAO)
    private readonly config: Pick<
      Configuracao,
      'NODE_ENV' | 'PERMITIR_ADAPTADORES_FALSOS' | 'FRETE_FIXO_CENTAVOS'
    >,
  ) {
    this.disponivel = adaptadoresFalsosPermitidos(config);
    if (this.disponivel && config.NODE_ENV === 'production') {
      new Logger(FreteFixoFalso.name).warn(
        'frete falso em produção (PERMITIR_ADAPTADORES_FALSOS=sim): nunca com lojas reais',
      );
    }
  }

  montar(): ProvedorFrete {
    return this;
  }

  testarConexao(): Promise<void> {
    return Promise.resolve();
  }

  cotar(): Promise<OpcaoCotada[]> {
    return Promise.resolve([
      {
        id: 'fixo',
        nome: 'Entrega padrão',
        transportadora: null,
        prazoDias: 7,
        valorCentavos: this.config.FRETE_FIXO_CENTAVOS,
        volumes: [],
      },
    ]);
  }
}
