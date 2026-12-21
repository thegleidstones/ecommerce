import { Injectable } from '@nestjs/common';
import type { ContingenciaFrete, FreteLoja, FreteLojaResposta } from '@ecommerce/contratos';
import { eq } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { freteLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';

type LinhaFrete = typeof freteLoja.$inferSelect;

const ENDERECO = [
  'cep',
  'logradouro',
  'numero',
  'complemento',
  'bairro',
  'cidade',
  'uf',
] as const satisfies readonly (keyof LinhaFrete['endereco'])[];

/**
 * Dados de envio da loja (etapa 5, fatia 8a; decisão 0009): remetente e frete de contingência. Só o
 * dono (`integracoes.gerir`). Traz documento: nunca em log nem evento, e a auditoria leva só os
 * nomes dos campos que mudaram.
 */
@Injectable()
export class DadosEnvioService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async ler(): Promise<FreteLojaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return paraResposta(await this.banco.transacao((tx) => this.buscar(tx, tenantId)));
  }

  /** Grava o conjunto inteiro. Sem mudança: devolve o estado, sem escrever. */
  async salvar({ remetente, contingencia, postagemDias }: FreteLoja): Promise<FreteLojaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const valores = {
      remetenteNome: remetente.nome,
      remetenteDocumento: remetente.documento,
      remetenteTelefone: remetente.telefone,
      remetenteEmail: remetente.email,
      inscricaoEstadual: remetente.inscricaoEstadual ?? null,
      endereco: remetente.endereco,
      contingenciaCentavos: contingencia?.valorCentavos ?? null,
      contingenciaPrazoDias: contingencia?.prazoDias ?? null,
      postagemDias,
    };
    return this.banco.transacao(async (tx) => {
      const atual = await this.buscar(tx, tenantId, true);
      const mudou = (campo: Exclude<keyof typeof valores, 'endereco'>) =>
        (atual?.[campo] ?? null) !== valores[campo];
      const campos = [
        ...(mudou('remetenteNome') ? ['nome'] : []),
        ...(mudou('remetenteDocumento') ? ['documento'] : []),
        ...(mudou('remetenteTelefone') ? ['telefone'] : []),
        ...(mudou('remetenteEmail') ? ['email'] : []),
        ...(mudou('inscricaoEstadual') ? ['inscricao_estadual'] : []),
        // O jsonb não guarda a ordem das chaves: compara campo a campo.
        ...(ENDERECO.some((c) => atual?.endereco[c] !== valores.endereco[c]) ? ['endereco'] : []),
        ...(mudou('contingenciaCentavos') || mudou('contingenciaPrazoDias')
          ? ['contingencia']
          : []),
        ...(mudou('postagemDias') ? ['postagem_dias'] : []),
      ];
      if (atual && campos.length === 0) return paraResposta(atual);
      const [linha] = await tx
        .insert(freteLoja)
        .values({ tenantId, ...valores })
        .onConflictDoUpdate({ target: freteLoja.tenantId, set: valores })
        .returning();
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'frete.dados_alterados',
        alvo: `loja:${tenantId}`,
        dados: { campos },
      });
      return paraResposta(linha);
    });
  }

  private async buscar(
    tx: Transacao,
    tenantId: string,
    travar = false,
  ): Promise<LinhaFrete | undefined> {
    const consulta = tx.select().from(freteLoja).where(eq(freteLoja.tenantId, tenantId));
    const [linha] = travar ? await consulta.for('update') : await consulta;
    return linha;
  }
}

function paraResposta(linha: LinhaFrete | undefined): FreteLojaResposta {
  if (!linha) return { remetente: null, contingencia: null, postagemDias: 0 };
  return {
    remetente: {
      nome: linha.remetenteNome,
      documento: linha.remetenteDocumento,
      telefone: linha.remetenteTelefone,
      email: linha.remetenteEmail,
      endereco: linha.endereco,
      ...(linha.inscricaoEstadual ? { inscricaoEstadual: linha.inscricaoEstadual } : {}),
    },
    contingencia:
      linha.contingenciaCentavos === null || linha.contingenciaPrazoDias === null
        ? null
        : { valorCentavos: linha.contingenciaCentavos, prazoDias: linha.contingenciaPrazoDias },
    postagemDias: linha.postagemDias,
  };
}

/** O que a cotação do frete usa dos dados de envio (fatia 8c). */
export interface DadosEnvioCotacao {
  origemCep: string | null;
  contingencia: ContingenciaFrete | null;
  postagemDias: number;
}

/** Lê, na transação da loja (RLS), só o que a cotação usa: nada do remetente além do CEP. */
export async function dadosEnvioParaCotacao(
  tx: Transacao,
  tenantId: string,
): Promise<DadosEnvioCotacao> {
  const [linha] = await tx
    .select({
      endereco: freteLoja.endereco,
      contingenciaCentavos: freteLoja.contingenciaCentavos,
      contingenciaPrazoDias: freteLoja.contingenciaPrazoDias,
      postagemDias: freteLoja.postagemDias,
    })
    .from(freteLoja)
    .where(eq(freteLoja.tenantId, tenantId));
  if (!linha) return { origemCep: null, contingencia: null, postagemDias: 0 };
  return {
    origemCep: linha.endereco.cep,
    contingencia:
      linha.contingenciaCentavos === null || linha.contingenciaPrazoDias === null
        ? null
        : { valorCentavos: linha.contingenciaCentavos, prazoDias: linha.contingenciaPrazoDias },
    postagemDias: linha.postagemDias,
  };
}
