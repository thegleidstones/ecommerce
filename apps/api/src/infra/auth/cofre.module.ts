import { Global, Module } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { COFRE_SEGREDOS, type CofreSegredos, CofreSegredosLocal } from './cofre-segredos.js';

/**
 * Cofre de segredos na API e no worker (etapa 5, decisão 0008): o worker decifra as credenciais
 * das integrações das lojas para montar os adaptadores de pagamento.
 */
@Global()
@Module({
  providers: [
    {
      provide: COFRE_SEGREDOS,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): CofreSegredos => {
        if (!configuracao.CHAVE_SEGREDOS) throw new Error('CHAVE_SEGREDOS não configurada.');
        return new CofreSegredosLocal(configuracao.CHAVE_SEGREDOS);
      },
    },
  ],
  exports: [COFRE_SEGREDOS],
})
export class CofreModule {}
