import { Inject, Injectable } from '@nestjs/common';
import type { PapelLojista } from '@ecommerce/contratos';
import type pg from 'pg';
import { POOL_SISTEMA } from './pool-sistema.js';

export interface ConviteParaEnvio {
  email: string;
  lojaNome: string;
  expiraEm: Date;
}

export interface RedefinicaoParaEnvio {
  email: string;
  expiraEm: Date;
}

export interface SenhaAlteradaParaEnvio {
  email: string;
  alteradaEm: Date;
}

export interface MembroParaAviso {
  email: string;
  papel: PapelLojista;
}

/**
 * E-mail de login do lojista para as mensagens da plataforma, pelo papel "sistema" (só no worker) e
 * por função SECURITY DEFINER de forma fixa: o papel "app" não lê e-mail de usuário (decisão 0003).
 * Só src/modules/emails importa este serviço (lint).
 */
@Injectable()
export class DestinatariosLojista {
  private readonly pool: pg.Pool;

  constructor(@Inject(POOL_SISTEMA) pool: pg.Pool | null) {
    if (!pool) throw new Error('SISTEMA_DATABASE_URL não configurada: só o worker envia e-mails.');
    this.pool = pool;
  }

  /** Só com o convite aberto, no prazo, da loja informada e com este hash; senão, null. */
  async doConvite(
    tenantId: string,
    conviteId: string,
    tokenHash: string,
  ): Promise<ConviteParaEnvio | null> {
    const { rows } = await this.pool.query<{ email: string; loja_nome: string; expira_em: Date }>(
      'select email, loja_nome, expira_em from convite_para_envio($1, $2, $3)',
      [tenantId, conviteId, tokenHash],
    );
    const linha = rows[0];
    return linha
      ? { email: linha.email, lojaNome: linha.loja_nome, expiraEm: linha.expira_em }
      : null;
  }

  /** Só com o link aberto, no prazo, com este hash e o usuário membro da loja; senão, null. */
  async daRedefinicao(
    tenantId: string,
    redefinicaoId: string,
    tokenHash: string,
  ): Promise<RedefinicaoParaEnvio | null> {
    const { rows } = await this.pool.query<{ email: string; expira_em: Date }>(
      'select email, expira_em from redefinicao_para_envio($1, $2, $3)',
      [tenantId, redefinicaoId, tokenHash],
    );
    const linha = rows[0];
    return linha ? { email: linha.email, expiraEm: linha.expira_em } : null;
  }

  /** Só até 12 h depois da troca e com o usuário membro da loja; senão, null. */
  async daSenhaAlterada(
    tenantId: string,
    usuarioId: string,
  ): Promise<SenhaAlteradaParaEnvio | null> {
    const { rows } = await this.pool.query<{ email: string; alterada_em: Date }>(
      'select email, alterada_em from senha_alterada_para_envio($1, $2)',
      [tenantId, usuarioId],
    );
    const linha = rows[0];
    return linha ? { email: linha.email, alteradaEm: linha.alterada_em } : null;
  }

  /** Só com o usuário membro da loja e com a senha já criada; senão, null. */
  async doAviso(tenantId: string, usuarioId: string): Promise<MembroParaAviso | null> {
    const { rows } = await this.pool.query<MembroParaAviso>(
      'select email, papel from membro_para_aviso($1, $2)',
      [tenantId, usuarioId],
    );
    return rows[0] ?? null;
  }
}
