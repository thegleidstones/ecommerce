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
import type { FastifyRequest } from 'fastify';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { LimitesService, MuitasTentativasException } from '../../infra/auth/limites.service.js';
import { conferirAssinaturaVitrine } from './assinatura-vitrine.js';
import { subdominioDoHost } from './host.js';
import { ResolucaoLojaService } from './resolucao-loja.service.js';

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
      requisicao.method,
      requisicao.url,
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

    requisicao.acesso = {
      ator: { tipo: 'visitante', id: null },
      tenantId: loja.tenantId,
      ip: origem.ip,
    };
    return true;
  }
}
