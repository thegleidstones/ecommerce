import { createHmac } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { chaveRedisDaLoja, chaveRedisGlobal } from '../redis/chaves.js';
import { REDIS } from '../redis/redis.module.js';
import { subchave } from './subchave.js';

const JANELA_MS = 15 * 60_000;
/** Por IP: teto alto (vários usuários atrás do mesmo NAT), contra varredura em massa. */
const MAX_POR_IP = 30;
/** Por conta: a partir desta falha, cada nova tentativa espera um atraso crescente. */
const FALHAS_SEM_ATRASO = 5;
const ATRASO_MAXIMO_MS = 5 * 60_000;
/** Uma tentativa de login por conta de cada vez (a reserva some sozinha se o processo cair). */
const RESERVA_MS = 10_000;
/** Códigos do segundo fator por usuário da equipe na janela, somando todas as sessões. */
const MAX_2FA_POR_USUARIO = 10;

export class MuitasTentativasException extends HttpException {
  constructor() {
    super(
      'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/**
 * Limites de tentativas no Redis (vale para todas as réplicas). E-mail e IP entram nas chaves só
 * como HMAC: o Redis não guarda dado pessoal. Sem bloqueio rígido por conta (evita que alguém
 * tranque a conta de outro de propósito): só atraso crescente entre tentativas, e uma tentativa
 * por conta de cada vez (uma rajada em paralelo não escapa do atraso).
 */
@Injectable()
export class LimitesService {
  private readonly chaveLimites: Buffer;
  private readonly chaveRecuperacao: Buffer;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIGURACAO) configuracao: Configuracao,
  ) {
    if (!configuracao.CHAVE_HMAC) throw new Error('CHAVE_HMAC não configurada.');
    const chave = Buffer.from(configuracao.CHAVE_HMAC, 'base64');
    this.chaveLimites = subchave(chave, 'limites');
    this.chaveRecuperacao = subchave(chave, 'codigos-recuperacao');
  }

  /** Chave do HMAC dos códigos de recuperação (separada da dos limites). */
  get hmacRecuperacao(): Buffer {
    return this.chaveRecuperacao;
  }

  private resumo(tipo: string, valor: string): string {
    return createHmac('sha256', this.chaveLimites)
      .update(`${tipo}:${valor}`)
      .digest('hex')
      .slice(0, 32);
  }

  /** INCR e prazo na mesma transação: nenhuma chave de limite fica sem validade. */
  private async contar(chave: string, prazoMs = JANELA_MS): Promise<number> {
    const [[, total]] = (await this.redis
      .multi()
      .incr(chave)
      .pexpire(chave, prazoMs, 'NX')
      .exec()) as [[null, number], [null, number]];
    return total;
  }

  /**
   * Antes de conferir a senha. Lança 429 se o IP passou do teto, se a conta está em atraso ou se
   * já há uma tentativa da mesma conta em andamento. Devolve a função que libera a reserva.
   */
  async antesDoLogin(
    dominio: string,
    email: string,
    ip: string | null,
  ): Promise<() => Promise<void>> {
    const conta = this.resumo('email', email);
    const tentativasIp = await this.contar(
      chaveRedisGlobal('limite', 'login', dominio, 'ip', this.resumo('ip', ip ?? 'sem-ip')),
    );
    if (tentativasIp > MAX_POR_IP) throw new MuitasTentativasException();
    if (await this.redis.exists(chaveRedisGlobal('limite', 'login', dominio, 'atraso', conta))) {
      throw new MuitasTentativasException();
    }
    const chaveReserva = chaveRedisGlobal('limite', 'login', dominio, 'reserva', conta);
    if ((await this.redis.set(chaveReserva, '1', 'PX', RESERVA_MS, 'NX')) !== 'OK') {
      throw new MuitasTentativasException();
    }
    return async () => {
      await this.redis.del(chaveReserva);
    };
  }

  /** Senha errada: conta a falha e, passado o limite, impõe atraso crescente (1 s, 2 s, 4 s...). */
  async falhaDeLogin(dominio: string, email: string): Promise<void> {
    const conta = this.resumo('email', email);
    const falhas = await this.contar(chaveRedisGlobal('limite', 'login', dominio, 'falhas', conta));
    if (falhas >= FALHAS_SEM_ATRASO) {
      const atraso = Math.min(1000 * 2 ** (falhas - FALHAS_SEM_ATRASO), ATRASO_MAXIMO_MS);
      await this.redis.set(
        chaveRedisGlobal('limite', 'login', dominio, 'atraso', conta),
        '1',
        'PX',
        atraso,
      );
    }
  }

  async sucessoDeLogin(dominio: string, email: string): Promise<void> {
    await this.redis.del(
      chaveRedisGlobal('limite', 'login', dominio, 'falhas', this.resumo('email', email)),
    );
  }

  /** Cada código de segundo fator conta, certo ou errado. */
  async tentativaSegundoFator(usuarioId: string): Promise<void> {
    if ((await this.contar(chaveRedisGlobal('limite', '2fa', usuarioId))) > MAX_2FA_POR_USUARIO) {
      throw new MuitasTentativasException();
    }
  }

  private readonly global = this.tetos((...partes) => chaveRedisGlobal('limite', ...partes));

  /** Rotas públicas sensíveis (definir senha por convite): teto por IP. */
  porIp(acao: string, ip: string | null, maximo = 20): Promise<void> {
    return this.global.porIp(acao, ip, maximo);
  }

  /** Conta mais uma ocorrência da ação para o IP na janela e devolve o total (sem lançar). */
  contarPorIp(acao: string, ip: string | null): Promise<number> {
    return this.global.contarPorIp(acao, ip);
  }

  /**
   * Tetos de uma loja (vitrine): as chaves ficam em `tenant:{id}:limite:...`, como todo dado de
   * loja no Redis, e somem junto com ela.
   */
  daLoja(tenantId: string): TetosDaLoja {
    return this.tetos((...partes) => chaveRedisDaLoja(tenantId, 'limite', ...partes));
  }

  private tetos(chave: (...partes: string[]) => string): TetosDaLoja {
    const chaveIp = (acao: string, ip: string | null) =>
      chave(acao, this.resumo('ip', ip ?? 'sem-ip'));
    const chaveValor = (acao: string, valor: string) => chave(acao, this.resumo('valor', valor));
    return {
      contarPorIp: (acao, ip) => this.contar(chaveIp(acao, ip)),
      porIp: async (acao, ip, maximo) => {
        if ((await this.contar(chaveIp(acao, ip))) > maximo) throw new MuitasTentativasException();
      },
      porValor: async (acao, valor, maximo) => {
        if ((await this.contar(chaveValor(acao, valor))) > maximo) {
          throw new MuitasTentativasException();
        }
      },
      conferirValor: async (acao, valor, maximo) => {
        const total = await this.redis.get(chaveValor(acao, valor));
        if (Number(total ?? 0) >= maximo) throw new MuitasTentativasException();
      },
      registrarValor: async (acao, valor) => {
        await this.contar(chaveValor(acao, valor));
      },
    };
  }
}

/** Tetos numa janela de 15 min. IP e valores entram nas chaves só como HMAC. */
export interface TetosDaLoja {
  /** Conta mais uma ocorrência e devolve o total (sem lançar). */
  contarPorIp(acao: string, ip: string | null): Promise<number>;
  porIp(acao: string, ip: string | null, maximo: number): Promise<void>;
  /** Teto por um valor qualquer (ex.: o token do carrinho). */
  porValor(acao: string, valor: string, maximo: number): Promise<void>;
  /**
   * Para tetos que só contam quando a ação dá certo: confere sem contar. Depois do sucesso, quem
   * chama usa `registrarValor`.
   */
  conferirValor(acao: string, valor: string, maximo: number): Promise<void>;
  registrarValor(acao: string, valor: string): Promise<void>;
}
