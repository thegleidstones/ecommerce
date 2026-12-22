import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  type AcessoAssistidoIniciado,
  type AcessoAssistidoResposta,
  type IniciarAcessoAssistidoEntrada,
  PERMISSOES_ACESSO_ASSISTIDO,
} from '@ecommerce/contratos';
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';
import {
  autorDoContexto,
  registrarAuditoriaLoja,
  registrarAuditoriaPlataforma,
} from '../../infra/auditoria/auditoria.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import { acessosAssistidos, tenants } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import {
  BancoPlataforma,
  type TransacaoPlataforma,
} from '../../infra/plataforma/banco-plataforma.service.js';

/** Início, consulta e fim do acesso assistido (etapa 7, fatia 5a; decisão 0011). */
@Injectable()
export class AcessoAssistidoService {
  constructor(
    private readonly banco: BancoPlataforma,
    private readonly contexto: ContextoRequisicao,
  ) {}

  /** Vale 60 minutos, sem renovação. Encerra o acesso que a pessoa já tinha aberto nesta loja. */
  async iniciar(
    lojaId: string,
    { motivo, chamado }: IniciarAcessoAssistidoEntrada,
  ): Promise<AcessoAssistidoIniciado> {
    const autor = this.autor();
    const usuarioId = autor.atorId!;
    try {
      return await this.banco.transacaoNaLoja(lojaId, async (tx) => {
        const [loja] = await tx
          .select({ id: tenants.id })
          .from(tenants)
          .where(eq(tenants.id, lojaId));
        if (!loja) throw new NotFoundException();
        await this.encerrarAbertos(
          tx,
          loja.id,
          and(eq(acessosAssistidos.tenantId, loja.id), eq(acessosAssistidos.usuarioId, usuarioId)),
        );
        const [acesso] = await tx
          .insert(acessosAssistidos)
          .values({
            tenantId: loja.id,
            usuarioId,
            motivo,
            chamado: chamado ?? null,
            expiraEm: sql`now() + interval '60 minutes'`,
          })
          .returning({ id: acessosAssistidos.id, expiraEm: acessosAssistidos.expiraEm });
        await this.registrar(tx, 'acesso_assistido.iniciado', loja.id, acesso!.id, motivo);
        return { id: acesso!.id, expiraEm: acesso!.expiraEm.toISOString() };
      });
    } catch (erro) {
      // Dois inícios ao mesmo tempo: só um fica aberto.
      if (violouUnicidade(erro, 'acessos_assistidos_aberto_key')) {
        throw new ConflictException('Outro acesso a esta loja acabou de começar. Tente de novo.');
      }
      throw erro;
    }
  }

  /** O acesso desta requisição, já conferido pelo guard. Para o lojista, `null`. */
  async consultar(): Promise<AcessoAssistidoResposta> {
    const acessoId = this.acessoAtual();
    if (!acessoId) return { acesso: null };
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [linha] = await this.banco.transacaoNaLoja(tenantId, (tx) =>
      tx
        .select({
          expiraEm: acessosAssistidos.expiraEm,
          restanteSegundos: sql<number>`greatest(0, floor(extract(epoch from ${acessosAssistidos.expiraEm} - now())))::int`,
          loja: {
            id: tenants.id,
            nome: tenants.nome,
            subdominio: tenants.subdominio,
            status: tenants.status,
          },
        })
        .from(acessosAssistidos)
        .innerJoin(tenants, eq(tenants.id, acessosAssistidos.tenantId))
        .where(and(eq(acessosAssistidos.id, acessoId), eq(acessosAssistidos.tenantId, tenantId))),
    );
    if (!linha) throw new NotFoundException();
    return {
      acesso: {
        id: acessoId,
        loja: linha.loja,
        permissoes: [...PERMISSOES_ACESSO_ASSISTIDO],
        expiraEm: linha.expiraEm.toISOString(),
        restanteSegundos: linha.restanteSegundos,
      },
    };
  }

  async encerrar(): Promise<void> {
    const acessoId = this.acessoAtual();
    if (!acessoId) throw new NotFoundException();
    const tenantId = this.contexto.tenantIdObrigatorio();
    await this.banco.transacaoNaLoja(tenantId, (tx) =>
      this.encerrarAbertos(
        tx,
        tenantId,
        and(eq(acessosAssistidos.tenantId, tenantId), eq(acessosAssistidos.id, acessoId)),
      ),
    );
  }

  private autor() {
    return autorDoContexto(this.contexto.atual());
  }

  private acessoAtual(): string | undefined {
    const ator = this.contexto.atual()?.ator;
    return ator?.tipo === 'equipe' ? ator.acessoAssistidoId : undefined;
  }

  /** O que já tinha vencido termina no próprio prazo e não gera linha de fim. */
  private async encerrarAbertos(
    tx: TransacaoPlataforma,
    tenantId: string,
    filtro: SQL | undefined,
  ): Promise<void> {
    const encerrados = await tx
      .update(acessosAssistidos)
      .set({ encerradoEm: sql`least(now(), ${acessosAssistidos.expiraEm})` })
      .where(and(filtro, isNull(acessosAssistidos.encerradoEm)))
      .returning({
        id: acessosAssistidos.id,
        vigente: sql<boolean>`${acessosAssistidos.expiraEm} > now()`,
      });
    for (const { id, vigente } of encerrados) {
      if (vigente) await this.registrar(tx, 'acesso_assistido.encerrado', tenantId, id);
    }
  }

  /** O histórico da loja não leva o motivo nem o id: o lojista lê `dados` inteiro. */
  private async registrar(
    tx: TransacaoPlataforma,
    acao: 'acesso_assistido.iniciado' | 'acesso_assistido.encerrado',
    tenantId: string,
    acessoId: string,
    motivo?: string,
  ): Promise<void> {
    const alvo = `loja:${tenantId}`;
    await registrarAuditoriaLoja(tx, this.autor(), tenantId, { acao, alvo });
    await registrarAuditoriaPlataforma(tx, this.autor(), {
      acao,
      alvo,
      dados: { loja_id: tenantId, acesso_id: acessoId, ...(motivo ? { motivo } : {}) },
    });
  }
}
