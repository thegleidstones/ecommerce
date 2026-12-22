import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { concatMap, type Observable } from 'rxjs';
import { registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { alvoDaRequisicao, recursoDaRequisicao } from '../../infra/auth/alvo-requisicao.js';
import { resumoDoErro } from '../../infra/erros/filtro-excecoes.js';
import { BancoPlataforma } from '../../infra/plataforma/banco-plataforma.service.js';
import { PainelAcessoController } from './acesso-assistido.controller.js';

const METODOS_DE_LEITURA = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Depois de uma escrita do acesso assistido com sucesso, grava "alteracao" no histórico da loja:
 * boa parte do catálogo não audita, e o lojista não veria a mudança. Se falhar, só registra no log: a
 * mudança já vale, e a linha da plataforma foi gravada antes.
 */
@Injectable()
export class HistoricoAcessoInterceptor implements NestInterceptor {
  private readonly logger = new Logger(HistoricoAcessoInterceptor.name);

  constructor(private readonly banco: BancoPlataforma) {}

  intercept(execucao: ExecutionContext, proximo: CallHandler): Observable<unknown> {
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    const { ator, tenantId } = requisicao.acesso ?? {};
    if (
      ator?.tipo !== 'equipe' ||
      !ator.acessoAssistidoId ||
      !tenantId ||
      METODOS_DE_LEITURA.has(requisicao.method) ||
      // Encerrar já grava a própria linha.
      execucao.getClass() === PainelAcessoController
    ) {
      return proximo.handle();
    }
    return proximo.handle().pipe(
      concatMap(async (resposta: unknown) => {
        await this.gravar(requisicao, tenantId, ator.id);
        return resposta;
      }),
    );
  }

  private async gravar(
    requisicao: FastifyRequest,
    tenantId: string,
    atorId: string,
  ): Promise<void> {
    const recurso = recursoDaRequisicao(requisicao);
    try {
      await this.banco.transacaoNaLoja(tenantId, (tx) =>
        registrarAuditoriaLoja(
          tx,
          {
            atorTipo: 'equipe',
            atorId,
            requestId: requisicao.id ?? null,
            ip: requisicao.ip ?? null,
          },
          tenantId,
          {
            acao: 'acesso_assistido.alteracao',
            alvo: alvoDaRequisicao(requisicao),
            dados: recurso ? { recurso } : {},
          },
        ),
      );
    } catch (erro) {
      this.logger.error(resumoDoErro(erro), 'alteração da equipe sem linha no histórico da loja');
    }
  }
}
