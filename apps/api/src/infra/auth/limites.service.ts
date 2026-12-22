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
/** Códigos errados do segundo fator em 24 h, contadas do primeiro: a partir deste, a conta bloqueia. */
export const MAX_ERROS_2FA_POR_DIA = 30;
const DIA_MS = 24 * 3600_000;
/**
 * Webhooks de pagamento (etapa 5, fatia 3a; risco M2 da decisão 0008): falhas por IP, somando
 * todas as lojas e provedores. Contadas de forma pessimista (cada webhook conta antes do banco e é
 * descontado quando aceito), para uma rajada em paralelo não passar inteira. Barra quem varre ids
 * de loja ou assina errado de fora. Os IPs oficiais do provedor ficam fora deste balde (fatia 3c;
 * A1 da 0008): qualquer conta do Asaas cadastra a URL de qualquer loja, e as falhas vindas do
 * próprio Asaas barrariam todas as lojas.
 */
const MAX_FALHAS_WEBHOOK_POR_IP = 30;
/**
 * Falhas de webhook vindas dos IPs do provedor, por loja (fatia 3c). Só barra a loja visada (uma
 * conta do Asaas com o token errado), nunca as outras. Pessimista como o balde global.
 */
const MAX_FALHAS_WEBHOOK_DO_PROVEDOR_POR_LOJA = 100;
/**
 * Falhas vindas dos IPs de um provedor, somando todas as lojas (revisão da 3c, M1). Alto (muitas
 * lojas recebem do mesmo provedor), só contra varredura de lojas por quem forjar o IP dele com um
 * TRUST_PROXY frouxo.
 */
const MAX_FALHAS_WEBHOOK_DO_PROVEDOR = 5000;
/** Desconta um webhook aceito só se o balde ainda existe (nunca cria chave sem validade). */
const DESCONTAR_SE_EXISTE = `if redis.call('exists', KEYS[1]) == 1 then return redis.call('decr', KEYS[1]) end return 0`;
/**
 * Webhooks de uma loja por IP (certos ou não), contra inundação de uma loja real. Generoso: o
 * Asaas interrompe a fila de envio depois de 15 falhas seguidas, e um 429 conta como falha.
 */
const MAX_WEBHOOK_POR_LOJA_E_IP = 600;
/** Testes de conexão por loja e provedor na janela (cada um é uma chamada ao provedor). */
const MAX_TESTES_INTEGRACAO = 10;
/** Autorizações (OAuth) de integração por loja e etapa na janela. */
const MAX_AUTORIZACOES_INTEGRACAO = 10;

/** De onde veio o webhook. */
export interface OrigemWebhook {
  /** Nome do provedor do caminho quando o IP é um dos oficiais dele (conferido por quem chama). */
  provedorDoIp?: string | null;
}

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

  /** Senha redefinida pelo link: as falhas e o atraso da senha antiga não valem para a nova. */
  async liberarConta(dominio: string, email: string): Promise<void> {
    const conta = this.resumo('email', email);
    await this.redis.del(
      chaveRedisGlobal('limite', 'login', dominio, 'falhas', conta),
      chaveRedisGlobal('limite', 'login', dominio, 'atraso', conta),
    );
  }

  /** Cada código de segundo fator conta, certo ou errado. */
  async tentativaSegundoFator(usuarioId: string): Promise<void> {
    if ((await this.contar(chaveRedisGlobal('limite', '2fa', usuarioId))) > MAX_2FA_POR_USUARIO) {
      throw new MuitasTentativasException();
    }
  }

  /**
   * Conta um código errado no dia e diz se passou do teto. Entrar não zera: quem usa a conta todo
   * dia apagaria os rastros do ataque. Só `liberarSegundoFator` zera.
   */
  async erroSegundoFator(usuarioId: string): Promise<boolean> {
    const erros = await this.contar(chaveRedisGlobal('limite', '2fa-erros-dia', usuarioId), DIA_MS);
    return erros >= MAX_ERROS_2FA_POR_DIA;
  }

  /** Link de acesso usado: os erros e as tentativas de antes não contam mais. */
  async liberarSegundoFator(usuarioId: string): Promise<void> {
    await this.redis.del(
      chaveRedisGlobal('limite', '2fa-erros-dia', usuarioId),
      chaveRedisGlobal('limite', '2fa', usuarioId),
    );
  }

  /**
   * Antes de ler qualquer coisa do banco para um webhook de pagamento: conta a falha provável do
   * IP (descontada em `webhookAceito`) e a entrega para a loja; 429 se o IP falhou demais ou se a
   * loja recebeu webhooks demais desse IP. `ip` já normalizado por quem chama (rede /64 no IPv6);
   * null quando desconhecido: aí vale só o teto da loja (um balde global único negaria a todos).
   * IP do provedor (`provedorDoIp`): fora do balde por IP e do teto total da loja; contam só as
   * falhas na loja (teto próprio) e, alto, as do provedor em todas as lojas.
   */
  async antesDoWebhook(
    tenantId: string,
    ip: string | null,
    { provedorDoIp = null }: OrigemWebhook = {},
  ): Promise<void> {
    if (ip !== null && provedorDoIp) {
      const doProvedor = await this.contar(this.chaveFalhasDoProvedor(provedorDoIp));
      if (doProvedor > MAX_FALHAS_WEBHOOK_DO_PROVEDOR) throw new MuitasTentativasException();
      const naLoja = await this.contar(this.chaveFalhasDoProvedorNaLoja(tenantId, provedorDoIp));
      if (naLoja > MAX_FALHAS_WEBHOOK_DO_PROVEDOR_POR_LOJA) throw new MuitasTentativasException();
      return;
    }
    if (ip !== null) {
      const falhas = await this.contar(this.chaveFalhasWebhook(ip));
      if (falhas > MAX_FALHAS_WEBHOOK_POR_IP) throw new MuitasTentativasException();
    }
    await this.daLoja(tenantId).porIp('webhook', ip, MAX_WEBHOOK_POR_LOJA_E_IP);
  }

  /** Webhook aceito (inclusive repetido): desconta a falha contada em `antesDoWebhook`. */
  async webhookAceito(
    tenantId: string,
    ip: string | null,
    { provedorDoIp = null }: OrigemWebhook = {},
  ): Promise<void> {
    if (ip === null) return;
    if (!provedorDoIp) {
      await this.redis.eval(DESCONTAR_SE_EXISTE, 1, this.chaveFalhasWebhook(ip));
      return;
    }
    await this.redis.eval(DESCONTAR_SE_EXISTE, 1, this.chaveFalhasDoProvedor(provedorDoIp));
    await this.redis.eval(
      DESCONTAR_SE_EXISTE,
      1,
      this.chaveFalhasDoProvedorNaLoja(tenantId, provedorDoIp),
    );
  }

  private chaveFalhasWebhook(ip: string): string {
    return chaveRedisGlobal('limite', 'webhook-falhas', this.resumo('ip', ip));
  }

  private chaveFalhasDoProvedor(provedor: string): string {
    return chaveRedisGlobal('limite', 'webhook-falhas-provedor', provedor);
  }

  private chaveFalhasDoProvedorNaLoja(tenantId: string, provedor: string): string {
    return chaveRedisDaLoja(tenantId, 'limite', 'webhook-falhas-provedor', provedor);
  }

  /**
   * Pedidos de teste de conexão por loja, categoria e provedor (o provedor real tem limite de
   * requisições e o teste roda numa fila compartilhada). 429 passado o teto.
   */
  testeDeIntegracao(tenantId: string, categoria: string, provedor: string): Promise<void> {
    return this.daLoja(tenantId).porValor(
      'integracao-teste',
      `${categoria}:${provedor}`,
      MAX_TESTES_INTEGRACAO,
    );
  }

  /** Autorização de integração (OAuth): um teto por loja para cada etapa. 429 passado o teto. */
  autorizacaoDeIntegracao(tenantId: string, etapa: 'autorizar' | 'concluir'): Promise<void> {
    return this.daLoja(tenantId).porValor(
      'integracao-autorizacao',
      etapa,
      MAX_AUTORIZACOES_INTEGRACAO,
    );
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
