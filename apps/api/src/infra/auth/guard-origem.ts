import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { METADADO_VITRINE } from '../../modules/vitrine/metadado-vitrine.js';
import { origensDaRota } from '../http/cors.js';
import { METADADO_WEBHOOK } from './metadados.js';

const METODOS_SEGUROS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Proteção contra CSRF: todo método que altera algo exige o cabeçalho Origin igual, exatamente, a
 * uma das origens aceitas pela rota (/master/* só as do Master, as outras só as do painel). Origin ausente é recusado. SameSite=Strict sozinho não basta: as
 * vitrines são subdomínios do mesmo site e podem ter código do lojista.
 *
 * Exceção: rotas /vitrine (METADADO_VITRINE). Elas só aceitam chamadas do servidor da loja com
 * assinatura HMAC (GuardVitrine), que um navegador não tem como produzir; o CSRF das escritas do
 * carrinho fica com as Server Actions da loja (Origin × Host).
 *
 * Exceção: webhooks de provedores (METADADO_WEBHOOK, caminho /webhooks/). Não usam cookie nem sessão:
 * cada um confere a assinatura do provedor antes de gravar qualquer coisa.
 */
@Injectable()
export class GuardOrigem implements CanActivate {
  private readonly logger = new Logger(GuardOrigem.name);

  constructor(
    @Inject(CONFIGURACAO) private readonly configuracao: Configuracao,
    private readonly reflector: Reflector,
  ) {}

  canActivate(execucao: ExecutionContext): boolean {
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    if (METODOS_SEGUROS.has(requisicao.method)) return true;
    const vitrine = this.reflector.getAllAndOverride<boolean>(METADADO_VITRINE, [
      execucao.getHandler(),
      execucao.getClass(),
    ]);
    // O caminho também precisa ser /vitrine: o metadado sozinho, posto por engano numa rota sem o
    // GuardVitrine, não abre escrita sem Origin (a suíte de isolamento confere o guard).
    if (vitrine && requisicao.url.startsWith('/vitrine/')) return true;
    const webhook = this.reflector.getAllAndOverride<boolean>(METADADO_WEBHOOK, [
      execucao.getHandler(),
      execucao.getClass(),
    ]);
    if (webhook && requisicao.url.startsWith('/webhooks/')) return true;
    const origem = requisicao.headers.origin;
    if (
      typeof origem === 'string' &&
      origensDaRota(this.configuracao, requisicao).includes(origem)
    ) {
      return true;
    }
    this.logger.warn({ metodo: requisicao.method }, 'origem recusada');
    throw new ForbiddenException('Origem não permitida.');
  }
}
