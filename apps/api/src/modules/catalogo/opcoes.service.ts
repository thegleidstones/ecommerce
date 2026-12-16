import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  AtualizarOpcaoEntrada,
  AtualizarOpcaoValorEntrada,
  CriarOpcaoEntrada,
  ListaOpcoesResposta,
  OpcaoResposta,
  OpcaoValorEntrada,
  OpcaoValorResposta,
} from '@ecommerce/contratos';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import { opcaoValores, opcoes } from '../../infra/banco/schema/index.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';

/** FK violada (23503): o valor está em uso por uma variação (RESTRICT). */
function emUso(erro: unknown): boolean {
  const causa = (erro as { cause?: unknown } | null)?.cause ?? erro;
  return (causa as { code?: unknown } | null)?.code === '23503';
}

function traduzirErro(erro: unknown): never {
  if (violouUnicidade(erro, 'opcoes_tenant_nome_key')) {
    throw new ConflictException({ mensagem: 'Já existe uma opção com este nome.' });
  }
  if (violouUnicidade(erro, 'opcao_valores_opcao_valor_key')) {
    throw new ConflictException({ mensagem: 'Este valor já existe nesta opção.' });
  }
  if (emUso(erro)) {
    throw new ConflictException({
      mensagem: 'Em uso por variações de produto: não pode ser apagado.',
    });
  }
  throw erro;
}

type LinhaValor = typeof opcaoValores.$inferSelect;

function paraValor(v: LinhaValor): OpcaoValorResposta {
  return { id: v.id, valor: v.valor, ordem: v.ordem, corHex: v.corHex };
}

/** Opções de variação reaproveitáveis por loja (Tamanho, Cor) e seus valores. */
@Injectable()
export class OpcoesService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async listar(): Promise<ListaOpcoesResposta> {
    return { itens: await this.banco.transacao((tx) => this.carregar(tx)) };
  }

  private async carregar(tx: Transacao, ids?: string[]): Promise<OpcaoResposta[]> {
    const lista = await tx
      .select()
      .from(opcoes)
      .where(ids ? inArray(opcoes.id, ids) : undefined)
      .orderBy(asc(opcoes.ordem), asc(opcoes.nome));
    if (lista.length === 0) return [];
    const valores = await tx
      .select()
      .from(opcaoValores)
      .where(
        inArray(
          opcaoValores.opcaoId,
          lista.map((o) => o.id),
        ),
      )
      .orderBy(asc(opcaoValores.ordem), asc(opcaoValores.valor));
    return lista.map((o) => ({
      id: o.id,
      nome: o.nome,
      ordem: o.ordem,
      valores: valores.filter((v) => v.opcaoId === o.id).map(paraValor),
    }));
  }

  private async uma(tx: Transacao, id: string): Promise<OpcaoResposta> {
    const [opcao] = await this.carregar(tx, [id]);
    if (!opcao) throw new NotFoundException();
    return opcao;
  }

  async criar(entrada: CriarOpcaoEntrada): Promise<OpcaoResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        const [opcao] = await tx
          .insert(opcoes)
          .values({ tenantId, nome: entrada.nome, ordem: entrada.ordem })
          .returning();
        if (entrada.valores.length > 0) {
          await tx.insert(opcaoValores).values(
            entrada.valores.map((v) => ({
              tenantId,
              opcaoId: opcao!.id,
              valor: v.valor,
              ordem: v.ordem,
              corHex: v.corHex ?? null,
            })),
          );
        }
        return this.uma(tx, opcao!.id);
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  async atualizar(id: string, entrada: AtualizarOpcaoEntrada): Promise<OpcaoResposta> {
    try {
      return await this.banco.transacao(async (tx) => {
        const [alterada] = await tx
          .update(opcoes)
          .set({ ...entrada, updatedAt: new Date() })
          .where(eq(opcoes.id, id))
          .returning({ id: opcoes.id });
        if (!alterada) throw new NotFoundException();
        return this.uma(tx, id);
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  /** Apaga a opção e os valores (cascata); recusa (409) se algum valor estiver em variação. */
  async apagar(id: string): Promise<void> {
    try {
      await this.banco.transacao(async (tx) => {
        const apagadas = await tx
          .delete(opcoes)
          .where(eq(opcoes.id, id))
          .returning({ id: opcoes.id });
        if (apagadas.length === 0) throw new NotFoundException();
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  async criarValor(opcaoId: string, entrada: OpcaoValorEntrada): Promise<OpcaoValorResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        await this.uma(tx, opcaoId);
        const [valor] = await tx
          .insert(opcaoValores)
          .values({
            tenantId,
            opcaoId,
            valor: entrada.valor,
            ordem: entrada.ordem,
            corHex: entrada.corHex ?? null,
          })
          .returning();
        return paraValor(valor!);
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  async atualizarValor(
    opcaoId: string,
    valorId: string,
    entrada: AtualizarOpcaoValorEntrada,
  ): Promise<OpcaoValorResposta> {
    try {
      return await this.banco.transacao(async (tx) => {
        const [valor] = await tx
          .update(opcaoValores)
          .set({ ...entrada, updatedAt: new Date() })
          .where(and(eq(opcaoValores.id, valorId), eq(opcaoValores.opcaoId, opcaoId)))
          .returning();
        if (!valor) throw new NotFoundException();
        return paraValor(valor);
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  async apagarValor(opcaoId: string, valorId: string): Promise<void> {
    try {
      await this.banco.transacao(async (tx) => {
        const apagados = await tx
          .delete(opcaoValores)
          .where(and(eq(opcaoValores.id, valorId), eq(opcaoValores.opcaoId, opcaoId)))
          .returning({ id: opcaoValores.id });
        if (apagados.length === 0) throw new NotFoundException();
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }
}
