import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lojistaPode, type PermissaoLojista } from '@ecommerce/contratos';
import type { FastifyRequest } from 'fastify';
import { type MotivoNegacaoLojista, ResolvedorAcesso } from '../banco/resolvedor-acesso.service.js';
import { METADADO_PERMISSAO } from './metadados.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CABECALHO_LOJA = 'x-loja';

/**
 * A loja pedida (cabeçalho x-loja) só vale se o usuário tiver vínculo com ela, conferido no banco.
 * O que o cliente envia nunca é aceito sozinho. Só depois a loja entra no contexto da requisição.
 * Toda negação (sem vínculo, loja suspensa, sem permissão) fica na auditoria da plataforma.
 */
@Injectable()
export class GuardLojista implements CanActivate {
  private readonly logger = new Logger(GuardLojista.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly resolvedor: ResolvedorAcesso,
  ) {}

  async canActivate(execucao: ExecutionContext): Promise<boolean> {
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    const principal = requisicao.principal;
    if (principal?.tipo !== 'lojista') throw new ForbiddenException();

    const lojaPedida = requisicao.headers[CABECALHO_LOJA];
    if (typeof lojaPedida !== 'string' || !UUID.test(lojaPedida)) {
      throw new BadRequestException('Informe a loja no cabeçalho x-loja.');
    }

    const loja = lojaPedida.toLowerCase();
    const negar = async (motivo: MotivoNegacaoLojista, mensagem?: string): Promise<never> => {
      this.logger.warn({ ator_id: principal.id, motivo }, 'acesso do lojista negado');
      await this.resolvedor.registrarNegacao({
        usuarioId: principal.id,
        motivo,
        alvo: `${requisicao.method} ${requisicao.routeOptions.url ?? ''}`,
        lojaPedida: loja,
        requestId: requisicao.id ?? null,
        ip: requisicao.ip ?? null,
      });
      throw new ForbiddenException(mensagem);
    };

    const vinculo = (await this.resolvedor.lojasDoUsuario(principal.id)).find(
      (item) => item.tenantId === loja,
    );
    if (!vinculo) return negar('sem_vinculo');

    // Só depois do vínculo: quem não é da loja não descobre que ela está suspensa.
    // Loja pendente continua acessível (o lojista configura a loja antes da ativação).
    if (vinculo.statusLoja === 'suspensa') return negar('loja_suspensa', 'Loja suspensa.');

    const permissao = this.reflector.getAllAndOverride<PermissaoLojista>(METADADO_PERMISSAO, [
      execucao.getHandler(),
      execucao.getClass(),
    ]);
    if (!permissao || !lojistaPode(vinculo.papel, permissao)) return negar('sem_permissao');

    requisicao.acesso = {
      ator: { tipo: 'lojista', id: principal.id, papel: vinculo.papel },
      tenantId: vinculo.tenantId,
    };
    return true;
  }
}
