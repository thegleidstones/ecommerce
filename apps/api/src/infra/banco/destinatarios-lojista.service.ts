import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { POOL_SISTEMA } from './pool-sistema.js';

export interface ConviteParaEnvio {
  email: string;
  lojaNome: string;
  expiraEm: Date;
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
}
