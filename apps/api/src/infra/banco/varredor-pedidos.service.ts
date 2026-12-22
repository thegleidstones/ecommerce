import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { POOL_PG } from './pool-app.js';

export interface PedidoAExpirar {
  tenantId: string;
  pedidoId: string;
}

export interface IntegracaoARenovar {
  tenantId: string;
  integracaoId: string;
}

export interface EnvioAReconsultar {
  tenantId: string;
  envioId: string;
}

export interface CobrancaAReconsultar {
  tenantId: string;
  pagamentoId: string;
}

/**
 * Varredura entre lojas da expiração (etapa 4b, fatia 5), antes de haver loja no contexto. Usa as
 * funções SECURITY DEFINER pedidos_a_expirar e cobrancas_a_reconsultar (dono varredor_pedidos): o
 * papel "app" não lê pedidos sem loja definida, e as funções devolvem só (loja, id). Cada job relê
 * tudo sob RLS, na loja dele.
 */
@Injectable()
export class VarredorPedidos {
  constructor(@Inject(POOL_PG) private readonly pool: pg.Pool) {}

  async pedidosAExpirar(limite: number): Promise<PedidoAExpirar[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; pedido_id: string }>(
      'select tenant_id, pedido_id from pedidos_a_expirar($1)',
      [limite],
    );
    return rows.map((r) => ({ tenantId: r.tenant_id, pedidoId: r.pedido_id }));
  }

  async cobrancasAReconsultar(limite: number): Promise<CobrancaAReconsultar[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; pagamento_id: string }>(
      'select tenant_id, pagamento_id from cobrancas_a_reconsultar($1)',
      [limite],
    );
    return rows.map((r) => ({ tenantId: r.tenant_id, pagamentoId: r.pagamento_id }));
  }

  /** Estornos solicitados sem confirmação há mais de 15 min (etapa 5, fatia 5a). */
  async estornosAReconsultar(limite: number): Promise<CobrancaAReconsultar[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; pagamento_id: string }>(
      'select tenant_id, pagamento_id from estornos_a_reconsultar($1)',
      [limite],
    );
    return rows.map((r) => ({ tenantId: r.tenant_id, pagamentoId: r.pagamento_id }));
  }

  /**
   * Lojas com algum pagamento do provedor criado nos últimos `dias` (conciliação diária; etapa 5,
   * fatia 6a). Só a loja: o job relê a integração e os pagamentos sob RLS.
   */
  async lojasAConciliar(provedor: string, dias: number, limite: number): Promise<string[]> {
    const { rows } = await this.pool.query<{ tenant_id: string }>(
      'select tenant_id from lojas_a_conciliar($1, $2, $3)',
      [provedor, dias, limite],
    );
    return rows.map((r) => r.tenant_id);
  }

  /** Integrações com o token vencendo em menos de 10 dias (renovação diária; etapa 5, fatia 8a). */
  async integracoesARenovar(limite: number): Promise<IntegracaoARenovar[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; integracao_id: string }>(
      'select tenant_id, integracao_id from integracoes_a_renovar($1)',
      [limite],
    );
    return rows.map((r) => ({ tenantId: r.tenant_id, integracaoId: r.integracao_id }));
  }

  /**
   * Envios em compra ou cancelamento sem conclusão há mais de 15 min (etiqueta; etapa 5, fatia 8d).
   */
  async enviosAReconsultar(limite: number): Promise<EnvioAReconsultar[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; envio_id: string }>(
      'select tenant_id, envio_id from envios_a_reconsultar($1)',
      [limite],
    );
    return rows.map((r) => ({ tenantId: r.tenant_id, envioId: r.envio_id }));
  }

  /** Envios em trânsito sem consulta de rastreio há mais de 24 h (etapa 5, fatia 8e). */
  async enviosARastrear(limite: number): Promise<EnvioAReconsultar[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; envio_id: string }>(
      'select tenant_id, envio_id from envios_a_rastrear($1)',
      [limite],
    );
    return rows.map((r) => ({ tenantId: r.tenant_id, envioId: r.envio_id }));
  }
}
