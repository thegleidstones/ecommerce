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
import { credenciaisEquipe, usuariosEquipe } from '../banco/schema/index.js';
import { BancoPlataforma } from './banco-plataforma.service.js';

/**
 * Rotas do Master: exige sessão da equipe, usuário ativo, com o acesso em dia, e a permissão do papel.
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
        .select({
          papel: usuariosEquipe.papel,
          ativo: usuariosEquipe.ativo,
          totpAtivadoEm: credenciaisEquipe.totpAtivadoEm,
          cadastroLiberado: credenciaisEquipe.cadastro2faLiberado,
          bloqueadoEm: credenciaisEquipe.segundoFatorBloqueadoEm,
        })
        .from(usuariosEquipe)
        .innerJoin(credenciaisEquipe, eq(credenciaisEquipe.usuarioId, usuariosEquipe.id))
        .where(eq(usuariosEquipe.id, usuarioId)),
    );
    // Bloqueada ou com o segundo fator refeito, a pessoa depende de um link novo: a sessão antiga não
    // vale, mesmo que ainda esteja no Redis (o comando do primeiro administrador não o acessa).
    const precisaDeLink =
      usuario?.bloqueadoEm || (!usuario?.totpAtivadoEm && !usuario?.cadastroLiberado);
    return usuario?.ativo && !precisaDeLink ? papelEquipeSchema.parse(usuario.papel) : null;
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
