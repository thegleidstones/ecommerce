import { Module } from '@nestjs/common';
import { IntegracoesModule } from '../integracoes/integracoes.module.js';
import { FabricaPagamentoAsaas } from './asaas/fabrica-pagamento-asaas.js';
import { FabricaPagamentoFalso } from './fabrica-pagamento-falso.js';
import {
  FABRICAS_PAGAMENTO,
  type FabricaProvedorPagamento,
  FabricasPagamento,
} from './fabricas-pagamento.js';
import { ProvedorPagamentoFalso } from './provedor-pagamento-falso.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/**
 * Pagamentos (etapa 4b; etapa 5, decisão 0008). O provedor é o da integração de cada loja
 * (ResolvedorProvedorPagamento), montado pela fábrica registrada com o nome dele. Um provedor novo
 * entra como mais uma fábrica em FABRICAS_PAGAMENTO.
 */
@Module({
  imports: [IntegracoesModule],
  providers: [
    ProvedorPagamentoFalso,
    FabricaPagamentoFalso,
    FabricaPagamentoAsaas,
    {
      provide: FABRICAS_PAGAMENTO,
      inject: [FabricaPagamentoFalso, FabricaPagamentoAsaas],
      useFactory: (...fabricas: FabricaProvedorPagamento[]) => fabricas,
    },
    FabricasPagamento,
    ResolvedorProvedorPagamento,
  ],
  // O falso também é exportado para a simulação (vitrine) e o envio do webhook (worker). O núcleo
  // das integrações vai junto (webhook e rotas do painel usam o cache negativo).
  exports: [
    ResolvedorProvedorPagamento,
    FabricasPagamento,
    ProvedorPagamentoFalso,
    IntegracoesModule,
  ],
})
export class PagamentosModule {}
