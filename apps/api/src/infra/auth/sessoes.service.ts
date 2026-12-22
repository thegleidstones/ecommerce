import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { chaveRedisGlobal } from '../redis/chaves.js';
import { REDIS } from '../redis/redis.module.js';

export type DominioLogin = 'lojista' | 'equipe';

/** Validade por domínio: inatividade (renovada a cada uso) e limite absoluto desde o login. */
export const VALIDADE: Record<DominioLogin, { inatividadeMs: number; absolutaMs: number }> = {
  lojista: { inatividadeMs: 7 * 24 * 3600_000, absolutaMs: 30 * 24 * 3600_000 },
  equipe: { inatividadeMs: 30 * 60_000, absolutaMs: 12 * 3600_000 },
};

const PRE2FA_MS = 5 * 60_000;
export const MAX_TENTATIVAS_PRE2FA = 5;

interface RegistroSessao {
  usuarioId: string;
  /** Versão das credenciais do usuário quando a sessão nasceu; incrementar revoga todas. */
  versao: number;
  absolutaEm: number;
}

export interface SessaoPre2fa {
  usuarioId: string;
  etapa: 'segundo_fator' | 'cadastrar_segundo_fator';
  /** Segredo TOTP ainda não confirmado (cifrado pelo cofre), durante o cadastro. */
  segredoPendente: string | null;
  /**
   * Versão das credenciais, lida antes de conferir a senha. Trocar a senha, desativar ou bloquear a
   * incrementa e derruba também quem está entre a senha e o código.
   */
  versao: number;
}

/** 32 bytes aleatórios; no Redis só o SHA-256 (quem lê o Redis não consegue usar a sessão). */
function novoToken(): string {
  return randomBytes(32).toString('base64url');
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const TOKEN_VALIDO = /^[A-Za-z0-9_-]{43}$/;

/**
 * Sessões opacas no Redis (aplicação sem estado: qualquer réplica atende). Nada de JWT: revogar é
 * apagar a chave ou incrementar a versão do usuário.
 */
@Injectable()
export class SessoesService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  private chaveSessao(dominio: DominioLogin, token: string): string {
    return chaveRedisGlobal('auth', 'sessao', dominio, hashToken(token));
  }

  private chaveVersao(dominio: DominioLogin, usuarioId: string): string {
    return chaveRedisGlobal('auth', 'versao', dominio, usuarioId);
  }

  private chavePre2fa(token: string): string {
    return chaveRedisGlobal('auth', 'pre2fa', hashToken(token));
  }

  /** Versão atual das credenciais do usuário (0 se nunca foi revogado). */
  async versaoAtual(dominio: DominioLogin, usuarioId: string): Promise<number> {
    return Number((await this.redis.get(this.chaveVersao(dominio, usuarioId))) ?? 0);
  }

  /**
   * Cria a sessão e devolve o token (vai só no cookie). Sempre um token novo: sem fixação. Com
   * `versaoConferida`, a sessão nasce com ela: uma revogação feita nesse meio tempo já a invalida.
   */
  async criar(dominio: DominioLogin, usuarioId: string, versaoConferida?: number): Promise<string> {
    const token = novoToken();
    const versao = versaoConferida ?? (await this.versaoAtual(dominio, usuarioId));
    const { inatividadeMs, absolutaMs } = VALIDADE[dominio];
    const registro: RegistroSessao = { usuarioId, versao, absolutaEm: Date.now() + absolutaMs };
    await this.redis.set(
      this.chaveSessao(dominio, token),
      JSON.stringify(registro),
      'PX',
      inatividadeMs,
    );
    return token;
  }

  /** Usuário da sessão, ou null. Renova a inatividade; expira no limite absoluto ou se revogada. */
  async ler(dominio: DominioLogin, token: string | undefined): Promise<string | null> {
    if (!token || !TOKEN_VALIDO.test(token)) return null;
    const chave = this.chaveSessao(dominio, token);
    const bruto = await this.redis.get(chave);
    if (!bruto) return null;
    const registro = JSON.parse(bruto) as RegistroSessao;
    const versaoAtual = await this.versaoAtual(dominio, registro.usuarioId);
    if (Date.now() >= registro.absolutaEm || registro.versao !== versaoAtual) {
      await this.redis.del(chave);
      return null;
    }
    await this.redis.pexpire(
      chave,
      Math.min(VALIDADE[dominio].inatividadeMs, registro.absolutaEm - Date.now()),
    );
    return registro.usuarioId;
  }

  /** Encerra uma sessão (sair). Devolve o usuário dela, se existia. */
  async encerrar(dominio: DominioLogin, token: string | undefined): Promise<string | null> {
    if (!token || !TOKEN_VALIDO.test(token)) return null;
    const chave = this.chaveSessao(dominio, token);
    const bruto = await this.redis.getdel(chave);
    return bruto ? (JSON.parse(bruto) as RegistroSessao).usuarioId : null;
  }

  /** Revoga todas as sessões do usuário (troca de senha, bloqueio, desativação). Devolve a versão nova. */
  revogarTodas(dominio: DominioLogin, usuarioId: string): Promise<number> {
    return this.redis.incr(this.chaveVersao(dominio, usuarioId));
  }

  // ------------------------------------------------------------ segundo fator pendente (equipe)

  async criarPre2fa(sessao: SessaoPre2fa): Promise<string> {
    const token = novoToken();
    const chave = this.chavePre2fa(token);
    await this.redis
      .multi()
      .hset(chave, {
        usuarioId: sessao.usuarioId,
        etapa: sessao.etapa,
        segredoPendente: sessao.segredoPendente ?? '',
        versao: sessao.versao,
        tentativas: 0,
      })
      .pexpire(chave, PRE2FA_MS)
      .exec();
    return token;
  }

  async lerPre2fa(token: string | undefined): Promise<SessaoPre2fa | null> {
    if (!token || !TOKEN_VALIDO.test(token)) return null;
    const dados = await this.redis.hgetall(this.chavePre2fa(token));
    if (
      !dados.usuarioId ||
      (dados.etapa !== 'segundo_fator' && dados.etapa !== 'cadastrar_segundo_fator')
    ) {
      return null;
    }
    // Sem versão (sessão pendente de uma API anterior) também não vale: a pessoa entra de novo.
    const versao = Number(dados.versao ?? NaN);
    if (versao !== (await this.versaoAtual('equipe', dados.usuarioId))) {
      await this.encerrarPre2fa(token);
      return null;
    }
    return {
      usuarioId: dados.usuarioId,
      etapa: dados.etapa,
      segredoPendente: dados.segredoPendente || null,
      versao,
    };
  }

  /** Guarda o segredo em cadastro (o prazo de 5 min não é renovado). */
  async guardarSegredoPendente(token: string, segredoCifrado: string): Promise<boolean> {
    // Só grava se a sessão pendente ainda existe: HSET numa chave expirada a recriaria sem prazo.
    const gravou = await this.redis.eval(
      "if redis.call('exists', KEYS[1]) == 1 then redis.call('hset', KEYS[1], 'segredoPendente', ARGV[1]) return 1 end return 0",
      1,
      this.chavePre2fa(token),
      segredoCifrado,
    );
    return gravou === 1;
  }

  /**
   * Conta uma tentativa de código. Passou do máximo, a sessão pendente é destruída e o usuário
   * volta para a senha. Devolve true se ainda pode tentar.
   */
  async contarTentativaPre2fa(token: string): Promise<boolean> {
    const chave = this.chavePre2fa(token);
    const [[, tentativas], [, ttl]] = (await this.redis
      .multi()
      .hincrby(chave, 'tentativas', 1)
      .pttl(chave)
      .exec()) as [[null, number], [null, number]];
    // Sem prazo (-1): a chave tinha expirado e o HINCRBY a recriou vazia.
    if (tentativas > MAX_TENTATIVAS_PRE2FA || ttl < 0) {
      await this.redis.del(chave);
      return false;
    }
    return true;
  }

  async encerrarPre2fa(token: string | undefined): Promise<void> {
    if (token && TOKEN_VALIDO.test(token)) await this.redis.del(this.chavePre2fa(token));
  }
}
