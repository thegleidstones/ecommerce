import { Inject, Injectable } from '@nestjs/common';
import {
  papelLojistaSchema,
  statusLojaSchema,
  type PapelLojista,
  type StatusLoja,
} from '@ecommerce/contratos';
import type pg from 'pg';
import { POOL_PG } from './pool-app.js';

export interface VinculoLoja {
  tenantId: string;
  papel: PapelLojista;
  statusLoja: StatusLoja;
}

export type MotivoNegacaoLojista = 'sem_vinculo' | 'sem_permissao' | 'loja_suspensa';

export interface NegacaoLojista {
  usuarioId: string;
  motivo: MotivoNegacaoLojista;
  /** Método e rota (sem parâmetros preenchidos), ex.: "GET /painel/auditoria/:id". */
  alvo: string;
  lojaPedida: string;
  requestId: string | null;
  ip: string | null;
}

/**
 * Resolve as lojas de um usuário lojista antes de haver loja no contexto. Usa a função
 * SECURITY DEFINER lojas_do_usuario: o papel "app" não lê membros_loja sem loja definida.
 */
@Injectable()
export class ResolvedorAcesso {
  constructor(@Inject(POOL_PG) private readonly pool: pg.Pool) {}

  async lojasDoUsuario(usuarioId: string): Promise<VinculoLoja[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; papel: string; status: string }>(
      'select tenant_id, papel, status from lojas_do_usuario($1)',
      [usuarioId],
    );
    return rows.map((linha) => ({
      tenantId: linha.tenant_id,
      papel: papelLojistaSchema.parse(linha.papel),
      statusLoja: statusLojaSchema.parse(linha.status),
    }));
  }

  /**
   * Loja de um subdomínio (vitrine), pela função SECURITY DEFINER loja_por_subdominio: o papel
   * "app" não lê tenants sem loja definida. Só id e status; null se não houver loja.
   */
  async lojaPorSubdominio(
    subdominio: string,
  ): Promise<{ tenantId: string; status: StatusLoja } | null> {
    const { rows } = await this.pool.query<{ tenant_id: string; status: string }>(
      'select tenant_id, status from loja_por_subdominio($1)',
      [subdominio],
    );
    const linha = rows[0];
    return linha
      ? { tenantId: linha.tenant_id, status: statusLojaSchema.parse(linha.status) }
      : null;
  }

  /**
   * Grava a negação na auditoria da plataforma pela função SECURITY DEFINER
   * registrar_negacao_lojista: o papel "app" não acessa a tabela, e a função só aceita
   * motivos fixos e acao "acesso.negado".
   */
  async registrarNegacao(negacao: NegacaoLojista): Promise<void> {
    await this.pool.query('select registrar_negacao_lojista($1, $2, $3, $4, $5, $6)', [
      negacao.usuarioId,
      negacao.motivo,
      negacao.alvo,
      negacao.lojaPedida,
      negacao.requestId,
      negacao.ip,
    ]);
  }
}
