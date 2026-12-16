import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  AjustarEstoqueEntrada,
  ListaMovimentacoesResposta,
  ListaSaldosResposta,
  ListarMovimentacoesConsulta,
  MovimentacaoResposta,
  OrigemMovimentacao,
} from '@ecommerce/contratos';
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { autorDoContexto } from '../../infra/auditoria/auditoria.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import {
  estoqueMovimentacoes,
  estoqueSaldos,
  produtos,
  variacoes,
} from '../../infra/banco/schema/index.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';

type LinhaMovimentacao = typeof estoqueMovimentacoes.$inferSelect;

export function paraMovimentacao(linha: LinhaMovimentacao): MovimentacaoResposta {
  return {
    id: linha.id,
    variacaoId: linha.variacaoId,
    tipo: linha.tipo,
    quantidade: linha.quantidade,
    saldoApos: linha.saldoApos,
    origem: linha.origem,
    motivo: linha.motivo,
    criadoEm: linha.criadoEm.toISOString(),
  };
}

interface OpcoesAjuste {
  origem: OrigemMovimentacao;
  disponivelEsperado?: number | undefined;
  motivo?: string | undefined;
}

/**
 * Único ponto do código que altera `estoque_saldos` (regra de lint): saldo e movimentação mudam
 * juntos, na mesma transação, e o evento estoque.alterado vai para o outbox. Seção 9 da arquitetura.
 */
@Injectable()
export class EstoqueService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  private autor() {
    const { atorTipo, atorId } = autorDoContexto(this.contexto.atual());
    return { atorTipo, atorId };
  }

  /** Cria o saldo de uma variação nova; quantidade inicial vira uma entrada. */
  async iniciar(tx: Transacao, tenantId: string, variacaoId: string, quantidade: number) {
    await tx.insert(estoqueSaldos).values({ tenantId, variacaoId, disponivel: quantidade });
    if (quantidade > 0) {
      const [mov] = await tx
        .insert(estoqueMovimentacoes)
        .values({
          tenantId,
          variacaoId,
          tipo: 'entrada',
          quantidade,
          saldoApos: quantidade,
          origem: 'cadastro',
          ...this.autor(),
        })
        .returning();
      await this.evento(tx, mov!);
    }
  }

  /**
   * Define o saldo disponível (valor absoluto, o que o lojista contou). Trava a linha, grava a
   * diferença como "ajuste" e devolve a movimentação, ou null se nada mudou (idempotente).
   * Com `disponivelEsperado`, recusa (409) se o saldo mudou desde que o lojista o viu.
   */
  async definirDisponivel(
    tx: Transacao,
    tenantId: string,
    variacaoId: string,
    novo: number,
    opcoes: OpcoesAjuste,
  ): Promise<LinhaMovimentacao | null> {
    const [saldo] = await tx
      .select()
      .from(estoqueSaldos)
      .where(eq(estoqueSaldos.variacaoId, variacaoId))
      .for('update');
    if (!saldo) throw new NotFoundException();
    if (opcoes.disponivelEsperado !== undefined && opcoes.disponivelEsperado !== saldo.disponivel) {
      throw new ConflictException({
        mensagem: 'O saldo mudou desde a última leitura. Confira e tente de novo.',
        disponivelAtual: saldo.disponivel,
      });
    }
    const diferenca = novo - saldo.disponivel;
    if (diferenca === 0) return null;

    await tx
      .update(estoqueSaldos)
      .set({ disponivel: novo })
      .where(eq(estoqueSaldos.variacaoId, variacaoId));
    const [mov] = await tx
      .insert(estoqueMovimentacoes)
      .values({
        tenantId,
        variacaoId,
        tipo: 'ajuste',
        quantidade: diferenca,
        saldoApos: novo,
        origem: opcoes.origem,
        motivo: opcoes.motivo ?? null,
        ...this.autor(),
      })
      .returning();
    await this.evento(tx, mov!);
    return mov!;
  }

  /**
   * Reserva no checkout (seção 9): um único UPDATE condicional, então duas compras simultâneas
   * nunca passam do saldo. Devolve false se não houver saldo. Sem rota ainda (entra com o pedido).
   */
  async reservar(
    tx: Transacao,
    tenantId: string,
    variacaoId: string,
    quantidade: number,
    referenciaId: string,
  ): Promise<boolean> {
    if (!Number.isInteger(quantidade) || quantidade <= 0) return false;
    const [saldo] = await tx
      .update(estoqueSaldos)
      .set({
        disponivel: sql`${estoqueSaldos.disponivel} - ${quantidade}`,
        reservado: sql`${estoqueSaldos.reservado} + ${quantidade}`,
      })
      .where(
        and(
          eq(estoqueSaldos.variacaoId, variacaoId),
          sql`${estoqueSaldos.disponivel} >= ${quantidade}`,
        ),
      )
      .returning();
    if (!saldo) return false;
    const [mov] = await tx
      .insert(estoqueMovimentacoes)
      .values({
        tenantId,
        variacaoId,
        tipo: 'reserva',
        quantidade: -quantidade,
        saldoApos: saldo.disponivel,
        origem: 'pedido',
        referenciaId,
        ...this.autor(),
      })
      .returning();
    await this.evento(tx, mov!);
    return true;
  }

  private evento(tx: Transacao, mov: LinhaMovimentacao) {
    return gravarEventoOutbox(tx, {
      tenantId: mov.tenantId,
      tipo: 'estoque.alterado',
      agregadoId: mov.variacaoId,
      dados: { variacaoId: mov.variacaoId, movimentacaoId: mov.id, saldoApos: mov.saldoApos },
      chaveIdempotencia: `estoque.alterado:${mov.id}`,
    });
  }

  /** Nada disponível nem reservado (ou sem linha de saldo). */
  async semSaldo(tx: Transacao, variacaoId: string): Promise<boolean> {
    const [saldo] = await tx
      .select()
      .from(estoqueSaldos)
      .where(eq(estoqueSaldos.variacaoId, variacaoId));
    return !saldo || (saldo.disponivel === 0 && saldo.reservado === 0);
  }

  // ---------------------------------------------------------------- rotas

  async listarSaldos(produtoId: string): Promise<ListaSaldosResposta> {
    const linhas = await this.banco.transacao(async (tx) => {
      const [produto] = await tx
        .select({ id: produtos.id })
        .from(produtos)
        .where(and(eq(produtos.id, produtoId), isNull(produtos.excluidoEm)));
      if (!produto) throw new NotFoundException();
      return tx
        .select({
          variacaoId: variacoes.id,
          sku: variacoes.sku,
          disponivel: estoqueSaldos.disponivel,
          reservado: estoqueSaldos.reservado,
        })
        .from(variacoes)
        .innerJoin(
          estoqueSaldos,
          and(
            eq(estoqueSaldos.tenantId, variacoes.tenantId),
            eq(estoqueSaldos.variacaoId, variacoes.id),
          ),
        )
        .where(and(eq(variacoes.produtoId, produtoId), isNull(variacoes.excluidoEm)))
        .orderBy(asc(variacoes.ordem), asc(variacoes.createdAt));
    });
    return { itens: linhas };
  }

  async ajustar(
    variacaoId: string,
    entrada: AjustarEstoqueEntrada,
  ): Promise<MovimentacaoResposta | null> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const mov = await this.banco.transacao(async (tx) => {
      await this.variacaoExistente(tx, [variacaoId]);
      return this.definirDisponivel(tx, tenantId, variacaoId, entrada.disponivel, {
        origem: 'painel',
        disponivelEsperado: entrada.disponivelEsperado,
        motivo: entrada.motivo,
      });
    });
    return mov ? paraMovimentacao(mov) : null;
  }

  async movimentacoes(
    variacaoId: string,
    consulta: ListarMovimentacoesConsulta,
  ): Promise<ListaMovimentacoesResposta> {
    return this.banco.transacao(async (tx) => {
      await this.variacaoExistente(tx, [variacaoId]);
      const filtro = eq(estoqueMovimentacoes.variacaoId, variacaoId);
      const [{ total } = { total: 0 }] = await tx
        .select({ total: count() })
        .from(estoqueMovimentacoes)
        .where(filtro);
      const linhas = await tx
        .select()
        .from(estoqueMovimentacoes)
        .where(filtro)
        .orderBy(desc(estoqueMovimentacoes.criadoEm))
        .limit(consulta.porPagina)
        .offset((consulta.pagina - 1) * consulta.porPagina);
      return {
        itens: linhas.map(paraMovimentacao),
        total,
        pagina: consulta.pagina,
        porPagina: consulta.porPagina,
      };
    });
  }

  /** 404 se alguma variação não existir na loja (ou estiver excluída). */
  async variacaoExistente(tx: Transacao, ids: string[]): Promise<void> {
    const achadas = await tx
      .select({ id: variacoes.id })
      .from(variacoes)
      .where(and(inArray(variacoes.id, ids), isNull(variacoes.excluidoEm)));
    if (achadas.length !== new Set(ids).size) throw new NotFoundException();
  }
}
