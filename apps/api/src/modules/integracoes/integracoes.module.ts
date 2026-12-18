import { Module } from '@nestjs/common';
import { AusenciaIntegracao } from './ausencia-integracao.js';
import { IntegracoesLeitura } from './integracoes.leitura.js';

/**
 * Núcleo das integrações por loja (etapa 5; decisão 0008), na API e no worker: leitura das
 * integrações com as credenciais decifradas, para os módulos que montam adaptadores (pagamentos),
 * e o cache negativo de "loja sem integração" do webhook. As rotas do painel ficam no
 * IntegracoesApiModule.
 */
@Module({
  providers: [IntegracoesLeitura, AusenciaIntegracao],
  exports: [IntegracoesLeitura, AusenciaIntegracao],
})
export class IntegracoesModule {}
