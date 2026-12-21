import { Logger, Module } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { chaveSecretaDeTeste, chaveSiteDeTeste } from './chaves-teste-turnstile.js';
import { VERIFICADOR_HUMANO, type VerificadorHumano } from './verificador-humano.js';
import { VerificadorHumanoFalso } from './verificador-humano-falso.js';
import { VerificadorHumanoTurnstile } from './verificador-humano-turnstile.js';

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
          case 'turnstile': {
            const { TURNSTILE_CHAVE_SITE, TURNSTILE_CHAVE_SECRETA, DOMINIO_LOJAS } = config;
            if (!TURNSTILE_CHAVE_SITE || !TURNSTILE_CHAVE_SECRETA || !DOMINIO_LOJAS) {
              throw new Error('Turnstile sem as chaves ou sem DOMINIO_LOJAS.');
            }
            if (
              config.NODE_ENV === 'production' &&
              (chaveSecretaDeTeste(TURNSTILE_CHAVE_SECRETA) ||
                chaveSiteDeTeste(TURNSTILE_CHAVE_SITE))
            ) {
              new Logger(VerificacaoHumanaModule.name).warn(
                'Turnstile com chave de teste em produção (PERMITIR_ADAPTADORES_FALSOS=sim): nunca com lojas reais',
              );
            }
            return new VerificadorHumanoTurnstile({
              url: config.TURNSTILE_URL,
              chaveSite: TURNSTILE_CHAVE_SITE,
              chaveSecreta: TURNSTILE_CHAVE_SECRETA,
              dominioLojas: DOMINIO_LOJAS,
              timeoutMs: config.TURNSTILE_TIMEOUT_MS,
              log: new Logger(VerificadorHumanoTurnstile.name),
            });
          }
        }
      },
    },
  ],
  exports: [VERIFICADOR_HUMANO],
})
export class VerificacaoHumanaModule {}
