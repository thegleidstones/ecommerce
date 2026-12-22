import { Injectable } from '@nestjs/common';
import { equipePode, PERMISSOES_ACESSO_ASSISTIDO } from '@ecommerce/contratos';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { registrarAuditoriaPlataforma } from '../../infra/auditoria/auditoria.js';
import type {
  PedidoAcessoAssistido,
  ResultadoAcessoAssistido,
  VerificadorAcessoAssistido,
} from '../../infra/auth/acesso-assistido.js';
import { acessosAssistidos } from '../../infra/banco/schema/index.js';
import { papelAtivo } from '../../infra/plataforma/acesso-equipe.js';
import {
  BancoPlataforma,
  type TransacaoPlataforma,
} from '../../infra/plataforma/banco-plataforma.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Confere cada requisição do acesso assistido e grava a linha dela na auditoria da plataforma,
 * aceita ou negada, na mesma transação. A loja do x-loja vale na transação (RLS): o id de um acesso
 * a outra loja, ou de outra pessoa, não encontra nada.
 */
@Injectable()
export class VerificadorAcessoService implements VerificadorAcessoAssistido {
  constructor(private readonly banco: BancoPlataforma) {}

  verificar(pedido: PedidoAcessoAssistido): Promise<ResultadoAcessoAssistido> {
    const acessoId = pedido.acessoId.toLowerCase();
    return this.banco.transacaoNaLoja(pedido.tenantId, async (tx) => {
      const { resultado, motivo } = await this.conferir(tx, pedido, acessoId);
      await registrarAuditoriaPlataforma(
        tx,
        {
          atorTipo: 'equipe',
          atorId: pedido.usuarioId,
          requestId: pedido.requestId,
          ip: pedido.ip,
        },
        {
          acao: motivo ? 'acesso.negado' : 'acesso_assistido.requisicao',
          alvo: pedido.alvo,
          dados: {
            ...(motivo ? { motivo } : {}),
            loja_id: pedido.tenantId,
            acesso_id: UUID.test(acessoId) ? acessoId : null,
            ...(pedido.recurso ? { recurso: pedido.recurso } : {}),
          },
        },
      );
      return resultado;
    });
  }

  /** `motivo`: o da auditoria, mais detalhado que o da resposta. */
  private async conferir(
    tx: TransacaoPlataforma,
    { tenantId, usuarioId, permissao }: PedidoAcessoAssistido,
    acessoId: string,
  ): Promise<{ resultado: ResultadoAcessoAssistido; motivo?: string }> {
    const encerrado = { permitido: false, motivo: 'acesso_encerrado' } as const;
    if (!UUID.test(acessoId) || !(await this.vigente(tx, tenantId, usuarioId, acessoId))) {
      return { resultado: encerrado, motivo: 'acesso_assistido_encerrado' };
    }
    const papel = await papelAtivo(tx, usuarioId);
    if (!papel) return { resultado: encerrado, motivo: 'usuario_inativo' };
    // O papel pode ter mudado depois do início.
    if (!equipePode(papel, 'lojas.acessar')) {
      return { resultado: encerrado, motivo: 'sem_permissao' };
    }
    if (!permissao || !PERMISSOES_ACESSO_ASSISTIDO.includes(permissao)) {
      return {
        resultado: { permitido: false, motivo: 'sem_permissao' },
        motivo: 'sem_permissao',
      };
    }
    return { resultado: { permitido: true, acessoId, papel } };
  }

  private async vigente(
    tx: TransacaoPlataforma,
    tenantId: string,
    usuarioId: string,
    acessoId: string,
  ): Promise<boolean> {
    const linhas = await tx
      .select({ id: acessosAssistidos.id })
      .from(acessosAssistidos)
      .where(
        and(
          eq(acessosAssistidos.id, acessoId),
          eq(acessosAssistidos.tenantId, tenantId),
          eq(acessosAssistidos.usuarioId, usuarioId),
          isNull(acessosAssistidos.encerradoEm),
          gt(acessosAssistidos.expiraEm, sql`now()`),
        ),
      );
    return linhas.length > 0;
  }
}
