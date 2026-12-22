import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  type AcessoAssistidoEncerrado,
  CABECALHO_ACESSO_ASSISTIDO,
  lojistaPode,
  type PermissaoLojista,
} from '@ecommerce/contratos';
import type { FastifyRequest } from 'fastify';
import { type MotivoNegacaoLojista, ResolvedorAcesso } from '../banco/resolvedor-acesso.service.js';
import {
  VERIFICADOR_ACESSO_ASSISTIDO,
  type VerificadorAcessoAssistido,
} from './acesso-assistido.js';
import { alvoDaRequisicao, recursoDaRequisicao } from './alvo-requisicao.js';
import { METADADO_PERMISSAO } from './metadados.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CABECALHO_LOJA = 'x-loja';

/**
 * A loja pedida (cabeçalho x-loja) só vale se o usuário tiver vínculo com ela, conferido no banco.
 * O que o cliente envia nunca é aceito sozinho. Só depois a loja entra no contexto da requisição.
 * Toda negação (sem vínculo, loja suspensa, sem permissão) fica na auditoria da plataforma.
 *
 * A equipe entra só pelo acesso assistido: em vez do vínculo, vale o acesso aberto à loja, em
 * qualquer status dela, conferido e auditado a cada requisição (decisão 0011).
 */
@Injectable()
export class GuardLojista implements CanActivate {
  private readonly logger = new Logger(GuardLojista.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly resolvedor: ResolvedorAcesso,
    @Inject(VERIFICADOR_ACESSO_ASSISTIDO)
    private readonly acessoAssistido: VerificadorAcessoAssistido,
  ) {}

  async canActivate(execucao: ExecutionContext): Promise<boolean> {
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    const principal = requisicao.principal;
    if (!principal) throw new ForbiddenException();

    const lojaPedida = requisicao.headers[CABECALHO_LOJA];
    if (typeof lojaPedida !== 'string' || !UUID.test(lojaPedida)) {
      throw new BadRequestException('Informe a loja no cabeçalho x-loja.');
    }

    const loja = lojaPedida.toLowerCase();
    const permissao = this.reflector.getAllAndOverride<PermissaoLojista | undefined>(
      METADADO_PERMISSAO,
      [execucao.getHandler(), execucao.getClass()],
    );
    if (principal.tipo === 'equipe') {
      return this.liberarEquipe(requisicao, principal.id, loja, permissao);
    }

    const negar = async (motivo: MotivoNegacaoLojista, mensagem?: string): Promise<never> => {
      this.logger.warn({ ator_id: principal.id, motivo }, 'acesso do lojista negado');
      await this.resolvedor.registrarNegacao({
        usuarioId: principal.id,
        motivo,
        alvo: alvoDaRequisicao(requisicao),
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

    if (!permissao || !lojistaPode(vinculo.papel, permissao)) return negar('sem_permissao');

    requisicao.acesso = {
      ator: { tipo: 'lojista', id: principal.id, papel: vinculo.papel },
      tenantId: vinculo.tenantId,
    };
    return true;
  }

  private async liberarEquipe(
    requisicao: FastifyRequest,
    usuarioId: string,
    tenantId: string,
    permissao: PermissaoLojista | undefined,
  ): Promise<true> {
    const resultado = await this.acessoAssistido.verificar({
      usuarioId,
      tenantId,
      acessoId: String(requisicao.headers[CABECALHO_ACESSO_ASSISTIDO]),
      permissao,
      alvo: alvoDaRequisicao(requisicao),
      recurso: recursoDaRequisicao(requisicao),
      requestId: requisicao.id ?? null,
      ip: requisicao.ip ?? null,
    });
    if (!resultado.permitido) {
      this.logger.warn({ ator_id: usuarioId, motivo: resultado.motivo }, 'acesso da equipe negado');
      if (resultado.motivo === 'sem_permissao') throw new ForbiddenException();
      throw new ForbiddenException({
        mensagem: 'O acesso de suporte terminou.',
        motivo: 'acesso_assistido_encerrado',
      } satisfies AcessoAssistidoEncerrado);
    }
    requisicao.acesso = {
      ator: {
        tipo: 'equipe',
        id: usuarioId,
        papel: resultado.papel,
        acessoAssistidoId: resultado.acessoId,
      },
      tenantId,
    };
    return true;
  }
}
