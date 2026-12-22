import { Module } from '@nestjs/common';
import { IntegracoesModule } from '../integracoes/integracoes.module.js';
import { EnviosService } from './envios.service.js';
import { FABRICAS_FRETE, type FabricaProvedorFrete, FabricasFrete } from './fabricas-frete.js';
import { FreteFixoFalso } from './frete-fixo-falso.js';
import { FabricaFreteMelhorEnvio } from './melhor-envio/fabrica-frete-melhor-envio.js';
import { RastreioEnviosService } from './rastreio-envios.service.js';
import { ResolvedorProvedorFrete } from './resolvedor-provedor-frete.js';

/**
 * Frete (etapa 5, fatia 8a; decisão 0009), na API e no worker. O provedor é o da integração ativa
 * de cada loja; um provedor novo entra como mais uma fábrica em FABRICAS_FRETE. A etiqueta (8d) fica
 * no EnviosService.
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
    // Etiqueta (fatia 8d): rotas na API, consumidores e varredura no worker.
    EnviosService,
    // Rastreio (fatia 8e): consumidor do webhook e varredura no worker.
    RastreioEnviosService,
  ],
  exports: [
    FabricasFrete,
    FabricaFreteMelhorEnvio,
    ResolvedorProvedorFrete,
    EnviosService,
    RastreioEnviosService,
  ],
})
export class FreteModule {}
