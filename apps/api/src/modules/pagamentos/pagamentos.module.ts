import { Logger, Module } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ProvedorPagamentoFalso } from './provedor-pagamento-falso.js';
import { PROVEDOR_PAGAMENTO, type ProvedorPagamento } from './provedor-pagamento.js';

/**
 * Pagamentos (etapa 4b, fatia 4; decisão 0006). Adaptador escolhido por PROVEDOR_PAGAMENTO; a
 * configuração recusa o falso em produção sem PERMITIR_ADAPTADORES_FALSOS=sim.
 */
@Module({
  providers: [
    ProvedorPagamentoFalso,
    {
      provide: PROVEDOR_PAGAMENTO,
      inject: [CONFIGURACAO, ProvedorPagamentoFalso],
      useFactory: (config: Configuracao, falso: ProvedorPagamentoFalso): ProvedorPagamento => {
        switch (config.PROVEDOR_PAGAMENTO) {
          case 'falso':
            if (config.NODE_ENV === 'production') {
              // Só chega aqui com PERMITIR_ADAPTADORES_FALSOS=sim (compose local de réplicas).
              new Logger(PagamentosModule.name).warn(
                'pagamento falso em produção (PERMITIR_ADAPTADORES_FALSOS=sim): nunca com lojas reais',
              );
            }
            return falso;
        }
      },
    },
  ],
  // O falso também é exportado para a simulação (vitrine) e o envio do webhook (worker), que só
  // existem com ele.
  exports: [PROVEDOR_PAGAMENTO, ProvedorPagamentoFalso],
})
export class PagamentosModule {}
