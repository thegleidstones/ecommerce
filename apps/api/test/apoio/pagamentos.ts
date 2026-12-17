import type { ProvedorPagamento } from '../../src/modules/pagamentos/provedor-pagamento.js';
import type { ResolvedorProvedorPagamento } from '../../src/modules/pagamentos/resolvedor-provedor-pagamento.js';

/**
 * Resolvedor que devolve sempre o mesmo adaptador (o ativo de qualquer loja e o do provedor com o
 * nome dele), para testar consumidores com um provedor de teste sem gravar integrações.
 */
export function resolvedorCom(provedor: ProvedorPagamento): ResolvedorProvedorPagamento {
  const fixo: Pick<ResolvedorProvedorPagamento, 'daLoja'> = {
    daLoja: (_tenantId, nome) =>
      Promise.resolve(nome === undefined || nome === provedor.nome ? provedor : null),
  };
  return fixo as ResolvedorProvedorPagamento;
}
