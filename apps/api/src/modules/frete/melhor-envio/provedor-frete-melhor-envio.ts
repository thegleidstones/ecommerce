import type { OpcaoFrete } from '@ecommerce/contratos';
import { z } from 'zod';
import { ErroProvedorFrete, type ProvedorFrete } from '../provedor-frete.js';
import type { ClienteMelhorEnvio, CredenciaisMelhorEnvio } from './cliente-melhor-envio.js';

/** Cotação de conferência: os CEPs e o pacote do exemplo da documentação, sem dado de ninguém. */
const COTACAO_DE_TESTE = {
  from: { postal_code: '96020360' },
  to: { postal_code: '01018020' },
  products: [
    {
      id: 'teste',
      width: 11,
      height: 17,
      length: 11,
      weight: 0.3,
      insurance_value: 10.1,
      quantity: 1,
    },
  ],
};

/** Adaptador do Melhor Envio com os tokens de uma loja. Por ora só o teste de conexão (fatia 8a). */
export class ProvedorFreteMelhorEnvio implements ProvedorFrete {
  readonly nome = 'melhor_envio';

  constructor(
    private readonly cliente: ClienteMelhorEnvio,
    private readonly credenciais: CredenciaisMelhorEnvio,
  ) {}

  /**
   * Uma cotação: usa a permissão de que a loja precisa e não traz dado pessoal (ao contrário de
   * GET /me).
   */
  async testarConexao(): Promise<void> {
    await this.cliente.post(
      this.credenciais.accessToken,
      '/api/v2/me/shipment/calculate',
      COTACAO_DE_TESTE,
      z.array(z.unknown()),
    );
  }

  /** Fatia 8c. Ninguém chega aqui: a fábrica declara `cotacaoDisponivel = false`. */
  cotar(): Promise<[OpcaoFrete, ...OpcaoFrete[]]> {
    return Promise.reject(
      new ErroProvedorFrete('cotacao_indisponivel', 'Cotação ainda não disponível.', false),
    );
  }
}
