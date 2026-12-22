import { Inject, Injectable } from '@nestjs/common';
import {
  papelLojistaSchema,
  statusLojaSchema,
  type PapelLojista,
  type StatusLoja,
} from '@ecommerce/contratos';
import type pg from 'pg';
import { POOL_LOGIN } from './pool-login.js';

export interface CredencialLojista {
  usuarioId: string;
  hashSenha: string;
}

export interface LojaDoUsuario {
  id: string;
  nome: string;
  subdominio: string;
  papel: PapelLojista;
  status: StatusLoja;
}

export interface Origem {
  requestId: string | null;
  ip: string | null;
}

/**
 * Credenciais do lojista pelo papel "login_lojista" (nem o "app" nem o "plataforma" leem hashes).
 * Cada operação é uma função SECURITY DEFINER com forma fixa.
 */
@Injectable()
export class CredenciaisLojista {
  private readonly pool: pg.Pool;

  constructor(@Inject(POOL_LOGIN) pool: pg.Pool | null) {
    if (!pool)
      throw new Error('LOGIN_DATABASE_URL não configurada: o login do lojista não pode subir.');
    this.pool = pool;
  }

  /** Hash para conferir a senha; null se o e-mail não existe ou ainda não tem senha. */
  async paraLogin(email: string): Promise<CredencialLojista | null> {
    const { rows } = await this.pool.query<{ usuario_id: string; hash_senha: string }>(
      'select usuario_id, hash_senha from credencial_lojista_para_login($1)',
      [email],
    );
    const linha = rows[0];
    return linha ? { usuarioId: linha.usuario_id, hashSenha: linha.hash_senha } : null;
  }

  /**
   * Consome o convite (uso único, atômico) e grava a primeira senha. Devolve o usuário, ou null se o
   * convite não vale (inexistente, usado, revogado, vencido) ou o usuário já tinha senha.
   */
  async definirSenhaPorConvite(
    tokenHash: string,
    hashSenha: string,
    origem: Origem,
  ): Promise<string | null> {
    const { rows } = await this.pool.query<{ usuario: string | null }>(
      'select definir_senha_por_convite($1, $2, $3, $4) as usuario',
      [tokenHash, hashSenha, origem.requestId, origem.ip],
    );
    return rows[0]?.usuario ?? null;
  }

  /**
   * Grava o pedido de link (1 h) e o evento que o envia, se o e-mail tem conta com senha e está
   * abaixo do teto. Não diz se gravou: a resposta da API é a mesma nos dois casos.
   */
  async solicitarRedefinicao(
    email: string,
    redefinicaoId: string,
    tokenHash: string,
    origem: Origem,
  ): Promise<void> {
    await this.pool.query('select solicitar_redefinicao_senha($1, $2, $3, $4, $5)', [
      email,
      redefinicaoId,
      tokenHash,
      origem.requestId,
      origem.ip,
    ]);
  }

  /** Consome o link (uso único, atômico) e troca a senha. Null se o link não vale. */
  async redefinirSenhaPorLink(
    tokenHash: string,
    hashSenha: string,
    origem: Origem,
  ): Promise<string | null> {
    const { rows } = await this.pool.query<{ usuario: string | null }>(
      'select redefinir_senha_por_link($1, $2, $3, $4) as usuario',
      [tokenHash, hashSenha, origem.requestId, origem.ip],
    );
    return rows[0]?.usuario ?? null;
  }

  /** Troca a senha se o hash ainda é o que foi conferido. False: ela mudou no meio do caminho. */
  async trocarSenha(
    { usuarioId, hashSenha }: CredencialLojista,
    hashNovo: string,
    origem: Origem,
  ): Promise<boolean> {
    const { rows } = await this.pool.query<{ trocou: boolean }>(
      'select trocar_senha_lojista($1, $2, $3, $4, $5) as trocou',
      [usuarioId, hashSenha, hashNovo, origem.requestId, origem.ip],
    );
    return rows[0]?.trocou === true;
  }

  async registrar(
    usuarioId: string,
    acao: 'auth.entrou' | 'auth.falhou' | 'auth.saiu',
    motivo: 'senha_incorreta' | null,
    origem: Origem,
  ): Promise<void> {
    await this.pool.query('select registrar_auth_lojista($1, $2, $3, $4, $5)', [
      usuarioId,
      acao,
      motivo,
      origem.requestId,
      origem.ip,
    ]);
  }

  /** O próprio usuário (GET /painel/auth/sessao). Fora do alcance do papel "app". */
  async lojistaPorId(
    usuarioId: string,
  ): Promise<{ id: string; nome: string; email: string } | null> {
    const { rows } = await this.pool.query<{ id: string; nome: string; email: string }>(
      'select id, nome, email from lojista_por_id($1)',
      [usuarioId],
    );
    return rows[0] ?? null;
  }

  /** Lojas do usuário com nome e subdomínio, para a escolha de loja no painel. */
  async lojasDoUsuario(usuarioId: string): Promise<LojaDoUsuario[]> {
    const { rows } = await this.pool.query<{
      tenant_id: string;
      nome: string;
      subdominio: string;
      papel: string;
      status: string;
    }>('select tenant_id, nome, subdominio, papel, status from painel_lojas_do_usuario($1)', [
      usuarioId,
    ]);
    return rows.map((linha) => ({
      id: linha.tenant_id,
      nome: linha.nome,
      subdominio: linha.subdominio,
      papel: papelLojistaSchema.parse(linha.papel),
      status: statusLojaSchema.parse(linha.status),
    }));
  }
}
