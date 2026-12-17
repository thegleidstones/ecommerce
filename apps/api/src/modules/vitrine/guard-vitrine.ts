import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { CABECALHOS_VITRINE, VALIDADE_ASSINATURA_VITRINE_MS } from '@ecommerce/contratos';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { LimitesService, MuitasTentativasException } from '../../infra/auth/limites.service.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { conferirAssinaturaVitrine } from './assinatura-vitrine.js';
import { subdominioDoHost } from './host.js';
import { ResolucaoLojaService } from './resolucao-loja.service.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Corpo exato recebido (rawBody do Nest), para conferir a assinatura da vitrine. */
    rawBody?: Buffer;
    /** Token do carrinho conferido na assinatura (rotas /vitrine/carrinho). */
    carrinhoVitrine?: string | null;
    /** Idempotency-Key conferida na assinatura (v3; checkout). */
    idempotenciaVitrine?: string | null;
  }
}

/**
 * Corpo bruto da requisição. Corpo já interpretado sem os bytes originais (um parser sem rawBody)
 * não tem como ser conferido: vira um valor que nunca confere com a assinatura.
 */
function corpoBruto(requisicao: FastifyRequest): Buffer | undefined {
  if (requisicao.rawBody) return requisicao.rawBody;
  return requisicao.body === undefined || requisicao.body === null
    ? undefined
    : Buffer.from('corpo-sem-bytes-originais');
}

const METODOS_LEITURA = new Set(['GET', 'HEAD']);

/** Chamadas sem assinatura válida por IP de conexão, na janela dos limites (15 min). */
const MAX_ASSINATURAS_INVALIDAS = 30;

/**
 * Rotas /vitrine (decisão 0005). Só a loja (BFF) chama: sem assinatura válida, 401. A loja vem do
 * Host repassado pela loja, nunca de um id enviado pelo cliente. Endereço desconhecido, loja
 * pendente ou suspensa dão o mesmo 404 (não revela o motivo). Só então a loja entra no contexto,
 * com o ator "visitante" e o IP real do cliente.
 */
@Injectable()
export class GuardVitrine implements CanActivate {
  private readonly logger = new Logger(GuardVitrine.name);
  private readonly chave: Buffer | null;
  private readonly dominioLojas: string | null;

  constructor(
    @Inject(CONFIGURACAO) configuracao: Configuracao,
    private readonly resolucao: ResolucaoLojaService,
    private readonly limites: LimitesService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.chave = configuracao.CHAVE_VITRINE
      ? Buffer.from(configuracao.CHAVE_VITRINE, 'base64')
      : null;
    this.dominioLojas = configuracao.DOMINIO_LOJAS ?? null;
  }

  async canActivate(execucao: ExecutionContext): Promise<boolean> {
    if (!this.chave || !this.dominioLojas) {
      throw new ServiceUnavailableException('Vitrine não configurada.');
    }
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    const origem = conferirAssinaturaVitrine(
      this.chave,
      requisicao.headers,
      { metodo: requisicao.method, caminho: requisicao.url, corpo: corpoBruto(requisicao) },
      Date.now(),
    );
    if (!origem) {
      // Conta pelo IP da conexão (não há IP assinado). Só a primeira da janela vai para o log, e
      // passado o teto responde 429. Chamadas com assinatura válida nunca passam por aqui, então
      // um erro da própria loja (chave trocada, relógio fora) não bloqueia o tráfego bom.
      const tentativas = await this.limites
        .contarPorIp('vitrine-assinatura', requisicao.ip ?? null)
        .catch(() => 0);
      if (tentativas <= 1) {
        this.logger.warn({ metodo: requisicao.method }, 'chamada da vitrine sem assinatura válida');
      }
      if (tentativas > MAX_ASSINATURAS_INVALIDAS) throw new MuitasTentativasException();
      throw new UnauthorizedException();
    }

    const subdominio = subdominioDoHost(origem.host, this.dominioLojas);
    const loja = subdominio ? await this.resolucao.porSubdominio(subdominio) : null;
    if (loja?.status !== 'ativa') throw new NotFoundException('Loja não encontrada.');

    // Escrita: cada assinatura vale uma vez. Quem copiar uma chamada da rede interna não consegue
    // repeti-la dentro da validade (somaria itens; no checkout, criaria outra tentativa).
    if (!METODOS_LEITURA.has(requisicao.method)) {
      const assinatura = String(requisicao.headers[CABECALHOS_VITRINE.assinatura]);
      const usada = await this.redis.set(
        chaveRedisDaLoja(loja.tenantId, 'vitrine-assinatura', assinatura),
        '1',
        'PX',
        2 * VALIDADE_ASSINATURA_VITRINE_MS,
        'NX',
      );
      if (usada === null) throw new UnauthorizedException();
    }

    requisicao.acesso = {
      ator: { tipo: 'visitante', id: null },
      tenantId: loja.tenantId,
      ip: origem.ip,
    };
    requisicao.carrinhoVitrine = origem.carrinho;
    requisicao.idempotenciaVitrine = origem.idempotencia;
    return true;
  }
}
