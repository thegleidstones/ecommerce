import { Logger, Module } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { FreteFixoFalso } from './frete-fixo-falso.js';
import { PROVEDOR_FRETE, type ProvedorFrete } from './provedor-frete.js';

/** Adaptador escolhido por PROVEDOR_FRETE; a configuração recusa o falso em produção. */
@Module({
  providers: [
    FreteFixoFalso,
    {
      provide: PROVEDOR_FRETE,
      inject: [CONFIGURACAO, FreteFixoFalso],
      useFactory: (config: Configuracao, fixoFalso: FreteFixoFalso): ProvedorFrete => {
        switch (config.PROVEDOR_FRETE) {
          case 'fixo-falso':
            if (config.NODE_ENV === 'production') {
              // Só chega aqui com PERMITIR_ADAPTADORES_FALSOS=sim (compose local de réplicas).
              new Logger(FreteModule.name).warn(
                'frete falso em produção (PERMITIR_ADAPTADORES_FALSOS=sim): nunca com lojas reais',
              );
            }
            return fixoFalso;
        }
      },
    },
  ],
  exports: [PROVEDOR_FRETE],
})
export class FreteModule {}
