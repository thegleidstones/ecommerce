import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  AutorAuditoria,
  ListaAuditoriaResposta,
  ListarAuditoriaConsulta,
  LojaPainelResposta,
  RegistroAuditoriaResposta,
} from '@ecommerce/contratos';
import { count, desc, eq, sql } from 'drizzle-orm';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { auditoriaLoja, tenants } from '../../infra/banco/schema/index.js';

type LinhaAuditoria = typeof auditoriaLoja.$inferSelect;

const ATOR_DO_AUTOR = {
  lojista: 'lojista',
  equipe_suporte: 'equipe',
  sistema: 'sistema',
} as const satisfies Record<AutorAuditoria, LinhaAuditoria['atorTipo']>;

/** Id e nome de quem está na loja hoje. A função só enxerga a loja da transação. */
async function nomesDaLoja(
  tx: Transacao,
  linhas: readonly LinhaAuditoria[],
): Promise<ReadonlyMap<string, string>> {
  if (!linhas.some((linha) => linha.atorTipo === 'lojista')) return new Map();
  const { rows } = await tx.execute<{ id: string; nome: string }>(
    sql`select id, nome from pessoas_da_loja()`,
  );
  return new Map(rows.map(({ id, nome }) => [id, nome]));
}

/** A equipe aparece só como "equipe de suporte": o lojista não vê id nem nome do funcionário. */
function paraRegistro(
  linha: LinhaAuditoria,
  nomes: ReadonlyMap<string, string>,
): RegistroAuditoriaResposta {
  const autor =
    linha.atorTipo === 'equipe'
      ? 'equipe_suporte'
      : linha.atorTipo === 'lojista'
        ? 'lojista'
        : 'sistema';
  const autorId = linha.atorTipo === 'lojista' ? linha.atorId : null;
  return {
    id: linha.id,
    acao: linha.acao,
    alvo: linha.alvo,
    autor,
    autorId,
    autorNome: (autorId && nomes.get(autorId)) || null,
    dados: linha.dados,
    criadoEm: linha.criadoEm.toISOString(),
  };
}

/** Consultas do painel do lojista. Tudo passa por BancoLoja: o RLS limita à loja do contexto. */
@Injectable()
export class PainelLojaService {
  constructor(private readonly banco: BancoLoja) {}

  async lojaAtual(): Promise<LojaPainelResposta> {
    const [loja] = await this.banco.transacao((tx) =>
      tx
        .select({
          id: tenants.id,
          nome: tenants.nome,
          subdominio: tenants.subdominio,
          status: tenants.status,
        })
        .from(tenants),
    );
    if (!loja) throw new NotFoundException();
    return loja;
  }

  historico({
    pagina,
    porPagina,
    autor,
  }: ListarAuditoriaConsulta): Promise<ListaAuditoriaResposta> {
    const filtro = autor ? eq(auditoriaLoja.atorTipo, ATOR_DO_AUTOR[autor]) : undefined;
    return this.banco.transacao(async (tx) => {
      const [contagem] = await tx.select({ total: count() }).from(auditoriaLoja).where(filtro);
      const linhas = await tx
        .select()
        .from(auditoriaLoja)
        .where(filtro)
        // "nulls last" é a ordem do índice auditoria_loja_tenant_idx: sem isso, cada página ordenaria o
        // histórico inteiro. O id desempata as linhas da mesma transação, que têm a mesma data.
        .orderBy(sql`${auditoriaLoja.criadoEm} desc nulls last`, desc(auditoriaLoja.id))
        .limit(porPagina)
        .offset((pagina - 1) * porPagina);
      const nomes = await nomesDaLoja(tx, linhas);
      return {
        itens: linhas.map((linha) => paraRegistro(linha, nomes)),
        total: contagem?.total ?? 0,
        pagina,
        porPagina,
      };
    });
  }

  registro(id: string): Promise<RegistroAuditoriaResposta> {
    return this.banco.transacao(async (tx) => {
      const [linha] = await tx.select().from(auditoriaLoja).where(eq(auditoriaLoja.id, id));
      if (!linha) throw new NotFoundException();
      return paraRegistro(linha, await nomesDaLoja(tx, [linha]));
    });
  }
}
