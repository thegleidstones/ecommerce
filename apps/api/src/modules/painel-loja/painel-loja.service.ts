import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  ListaAuditoriaResposta,
  LojaPainelResposta,
  RegistroAuditoriaResposta,
} from '@ecommerce/contratos';
import { desc, eq } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { auditoriaLoja, tenants } from '../../infra/banco/schema/index.js';

type LinhaAuditoria = typeof auditoriaLoja.$inferSelect;

/** A equipe aparece só como "equipe de suporte": o lojista não vê id nem nome do funcionário. */
function paraRegistro(linha: LinhaAuditoria): RegistroAuditoriaResposta {
  const autor =
    linha.atorTipo === 'equipe'
      ? 'equipe_suporte'
      : linha.atorTipo === 'lojista'
        ? 'lojista'
        : 'sistema';
  return {
    id: linha.id,
    acao: linha.acao,
    alvo: linha.alvo,
    autor,
    autorId: linha.atorTipo === 'lojista' ? linha.atorId : null,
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

  async historico(): Promise<ListaAuditoriaResposta> {
    const linhas = await this.banco.transacao((tx) =>
      tx.select().from(auditoriaLoja).orderBy(desc(auditoriaLoja.criadoEm)).limit(50),
    );
    return { itens: linhas.map(paraRegistro) };
  }

  async registro(id: string): Promise<RegistroAuditoriaResposta> {
    const [linha] = await this.banco.transacao((tx) =>
      tx.select().from(auditoriaLoja).where(eq(auditoriaLoja.id, id)),
    );
    if (!linha) throw new NotFoundException();
    return paraRegistro(linha);
  }
}
