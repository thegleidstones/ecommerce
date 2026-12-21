import { Module } from '@nestjs/common';
import { IntegracoesModule } from '../integracoes/integracoes.module.js';
import { FABRICAS_FRETE, type FabricaProvedorFrete, FabricasFrete } from './fabricas-frete.js';
import { FreteFixoFalso } from './frete-fixo-falso.js';
import { FabricaFreteMelhorEnvio } from './melhor-envio/fabrica-frete-melhor-envio.js';
import { ResolvedorProvedorFrete } from './resolvedor-provedor-frete.js';

/**
 * Frete (etapa 5, fatia 8a; decisão 0009), na API e no worker. O provedor é o da integração ativa
 * de cada loja; um provedor novo entra como mais uma fábrica em FABRICAS_FRETE.
 */
@Module({
  imports: [IntegracoesModule],
  providers: [
    FreteFixoFalso,
    FabricaFreteMelhorEnvio,
    {
      provide: FABRICAS_FRETE,
      inject: [FreteFixoFalso, FabricaFreteMelhorEnvio],
      useFactory: (...fabricas: FabricaProvedorFrete[]) => fabricas,
    },
    FabricasFrete,
    ResolvedorProvedorFrete,
  ],
  exports: [FabricasFrete, FabricaFreteMelhorEnvio, ResolvedorProvedorFrete],
})
export class FreteModule {}
