import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  equipePode,
  papelEquipeSchema,
  type PapelEquipe,
  type PermissaoEquipe,
} from '@ecommerce/contratos';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { registrarAuditoriaPlataforma } from '../auditoria/auditoria.js';
import { METADADO_PERMISSAO, METADADO_SO_SESSAO } from '../auth/metadados.js';
import { usuariosEquipe } from '../banco/schema/index.js';
import { BancoPlataforma } from './banco-plataforma.service.js';

/**
 * Rotas do Master: exige sessão da equipe, usuário ativo e a permissão do papel.
 * Toda negação fica registrada na auditoria da plataforma.
 */
@Injectable()
export class GuardEquipe implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly banco: BancoPlataforma,
  ) {}

  async canActivate(execucao: ExecutionContext): Promise<boolean> {
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    const principal = requisicao.principal;
    const permissao = this.reflector.getAllAndOverride<PermissaoEquipe | undefined>(
      METADADO_PERMISSAO,
      [execucao.getHandler(), execucao.getClass()],
    );

    if (principal?.tipo !== 'equipe') {
      await this.negar(requisicao, 'nao_e_equipe');
    }
    const papel = await this.papelAtivo(principal!.id);
    if (!papel) await this.negar(requisicao, 'usuario_inativo');
    // Só do método: um @SessaoEquipe() na classe não pode anular a permissão de um método.
    const soSessao = this.reflector.get<boolean | undefined>(
      METADADO_SO_SESSAO,
      execucao.getHandler(),
    );
    if (!soSessao && (!permissao || !equipePode(papel!, permissao))) {
      await this.negar(requisicao, 'sem_permissao');
    }

    requisicao.acesso = {
      ator: { tipo: 'equipe', id: principal!.id, papel: papel! },
      tenantId: null,
    };
    return true;
  }

  private async papelAtivo(usuarioId: string): Promise<PapelEquipe | null> {
    const [usuario] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({ papel: usuariosEquipe.papel, ativo: usuariosEquipe.ativo })
        .from(usuariosEquipe)
        .where(eq(usuariosEquipe.id, usuarioId)),
    );
    return usuario?.ativo ? papelEquipeSchema.parse(usuario.papel) : null;
  }

  private async negar(requisicao: FastifyRequest, motivo: string): Promise<never> {
    const principal = requisicao.principal;
    await this.banco.transacaoGlobal((tx) =>
      registrarAuditoriaPlataforma(
        tx,
        {
          atorTipo: principal?.tipo ?? 'sistema',
          atorId: principal?.id ?? null,
          requestId: requisicao.id ?? null,
          ip: requisicao.ip ?? null,
        },
        {
          acao: 'acesso.negado',
          alvo: `${requisicao.method} ${requisicao.routeOptions.url ?? ''}`,
          dados: { motivo },
        },
      ),
    );
    throw new ForbiddenException();
  }
}
