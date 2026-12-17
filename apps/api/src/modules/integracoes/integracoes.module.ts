import { Module } from '@nestjs/common';
import { IntegracoesLeitura } from './integracoes.leitura.js';

/**
 * Núcleo das integrações por loja (etapa 5; decisão 0008), na API e no worker: leitura das
 * integrações com as credenciais decifradas, para os módulos que montam adaptadores (pagamentos).
 * As rotas do painel ficam no IntegracoesApiModule.
 */
@Module({
  providers: [IntegracoesLeitura],
  exports: [IntegracoesLeitura],
})
export class IntegracoesModule {}
