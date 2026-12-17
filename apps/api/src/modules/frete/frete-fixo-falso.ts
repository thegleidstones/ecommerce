import { Inject, Injectable } from '@nestjs/common';
import type { OpcaoFrete } from '@ecommerce/contratos';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import type { ProvedorFrete } from './provedor-frete.js';

/** Frete de teste: um valor fixo para qualquer CEP (FRETE_FIXO_CENTAVOS). */
@Injectable()
export class FreteFixoFalso implements ProvedorFrete {
  constructor(@Inject(CONFIGURACAO) private readonly config: Configuracao) {}

  cotar(): Promise<[OpcaoFrete]> {
    return Promise.resolve([
      {
        id: 'fixo',
        nome: 'Entrega padrão',
        prazoDias: 7,
        valorCentavos: this.config.FRETE_FIXO_CENTAVOS,
      },
    ]);
  }
}
