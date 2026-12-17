import { Logger, Module } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { VERIFICADOR_HUMANO, type VerificadorHumano } from './verificador-humano.js';
import { VerificadorHumanoFalso } from './verificador-humano-falso.js';

/** Adaptador escolhido por VERIFICADOR_HUMANO; a configuração recusa o falso em produção. */
@Module({
  providers: [
    VerificadorHumanoFalso,
    {
      provide: VERIFICADOR_HUMANO,
      inject: [CONFIGURACAO, VerificadorHumanoFalso],
      useFactory: (config: Configuracao, falso: VerificadorHumanoFalso): VerificadorHumano => {
        switch (config.VERIFICADOR_HUMANO) {
          case 'falso':
            if (config.NODE_ENV === 'production') {
              // Só chega aqui com PERMITIR_ADAPTADORES_FALSOS=sim (compose local de réplicas).
              new Logger(VerificacaoHumanaModule.name).warn(
                'verificador humano falso em produção (PERMITIR_ADAPTADORES_FALSOS=sim): nunca com lojas reais',
              );
            }
            return falso;
        }
      },
    },
  ],
  exports: [VERIFICADOR_HUMANO],
})
export class VerificacaoHumanaModule {}
