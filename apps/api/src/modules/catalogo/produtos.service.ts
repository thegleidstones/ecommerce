import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  gerarSlug,
  lojistaPode,
  MAXIMO_VARIACOES_POR_PRODUTO,
  pendenciasFiscais,
  pendenciasPublicacao,
  type AtualizarProdutoEntrada,
  type AtualizarVariacaoEntrada,
  type CriarProdutoEntrada,
  type EdicaoMassaVariacoesEntrada,
  type GerarMatrizEntrada,
  type ListaProdutosResposta,
  type ListarProdutosConsulta,
  type OrigemMercadoria,
  type PermissaoLojista,
  type ProdutoLojaResposta,
  type ProdutoPainelResposta,
  type VariacaoEntrada,
  type VariacaoPainelResposta,
} from '@ecommerce/contratos';
import { and, asc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { versoesPublicas } from '../../infra/armazenamento/caminhos.js';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import {
  categorias,
  opcaoValores,
  produtoCategorias,
  produtos,
  slugRedirecionamentos,
  variacaoValores,
  variacoes,
} from '../../infra/banco/schema/index.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { carregarProduto, carregarVariacoes, paraLoja } from './catalogo.leitura.js';
import { assinatura, combinacoes, escaparLike, skuLivre, slugLivre } from './catalogo.regras.js';
import { EstoqueService } from './estoque.service.js';

type LinhaVariacao = typeof variacoes.$inferSelect;

const MENSAGEM_PUBLICACAO =
  'Para publicar, toda variação ativa precisa de preço, peso e dimensões.';

/** Erros do banco que viram resposta para o lojista (o resto segue para o filtro global: 500). */
function traduzirErro(erro: unknown): never {
  if (violouUnicidade(erro, 'variacoes_tenant_sku_key')) {
    throw new ConflictException({ mensagem: 'Já existe uma variação com este SKU.' });
  }
  if (violouUnicidade(erro, 'produtos_tenant_slug_key')) {
    throw new ConflictException({ mensagem: 'Já existe um produto com este endereço (slug).' });
  }
  if (violouUnicidade(erro, 'variacoes_produto_assinatura_key')) {
    throw new ConflictException({ mensagem: 'Já existe uma variação com esta combinação.' });
  }
  throw erro;
}

@Injectable()
export class ProdutosService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly estoque: EstoqueService,
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
  ) {}

  // ---------------------------------------------------------------- leitura

  async obter(id: string): Promise<ProdutoPainelResposta> {
    const produto = await this.banco.transacao((tx) => this.carregar(tx, id));
    if (!produto) throw new NotFoundException();
    return produto;
  }

  private carregar(tx: Transacao, id: string) {
    return carregarProduto(tx, id, this.config.IMAGENS_URL_PUBLICA);
  }

  /**
   * Busca simples no Postgres: trigramas sobre o texto normalizado (sem acento) e SKU exato.
   * Sem `status`, não lista os arquivados. Typesense fica para a Fase 2.
   */
  async listar(consulta: ListarProdutosConsulta): Promise<ListaProdutosResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const termo = consulta.q;
    const filtros = [sql`p.tenant_id = ${tenantId}`, sql`p.excluido_em is null`];
    filtros.push(
      consulta.status ? sql`p.status = ${consulta.status}` : sql`p.status <> 'arquivado'`,
    );
    if (consulta.categoriaId) {
      filtros.push(sql`exists (select 1 from produto_categorias pc
        where pc.tenant_id = p.tenant_id and pc.produto_id = p.id and pc.categoria_id = ${consulta.categoriaId})`);
    }
    if (termo) {
      filtros.push(sql`(p.busca_texto like '%' || lower(f_unaccent(${escaparLike(termo)})) || '%'
        or exists (select 1 from variacoes vs where vs.tenant_id = p.tenant_id and vs.produto_id = p.id
          and vs.excluido_em is null and vs.sku = ${termo.toUpperCase()}))`);
    }
    const ordem = termo
      ? sql`extensoes.similarity(p.busca_texto, lower(f_unaccent(${termo}))) desc, p.updated_at desc`
      : sql`p.updated_at desc`;
    const deslocamento = (consulta.pagina - 1) * consulta.porPagina;

    const linhas = await this.banco.transacao(
      async (tx) =>
        (
          await tx.execute<{
            id: string;
            tenant_id: string;
            nome: string;
            slug: string;
            marca: string | null;
            status: 'rascunho' | 'ativo' | 'arquivado';
            ncm: string | null;
            origem: OrigemMercadoria | null;
            cfop_padrao: string | null;
            cst_csosn: string | null;
            updated_at: Date | string;
            preco_minimo: number | null;
            total_variacoes: number;
            estoque_disponivel: number;
            imagem_id: string | null;
            imagem_versao: number | null;
            imagem_larguras: number[] | null;
            total: number;
          }>(sql`
          select p.id, p.tenant_id, p.nome, p.slug, p.marca, p.status, p.ncm, p.origem,
                 p.cfop_padrao, p.cst_csosn, p.updated_at,
                 agg.preco_minimo, agg.total_variacoes, agg.estoque_disponivel,
                 img.id as imagem_id, img.versao as imagem_versao, img.larguras as imagem_larguras,
                 (count(*) over ())::int as total
          from produtos p
          left join lateral (
            select (min(coalesce(v.preco_promocional_centavos, v.preco_centavos)) filter (where v.ativa))::int as preco_minimo,
                   count(*)::int as total_variacoes,
                   coalesce(sum(s.disponivel), 0)::int as estoque_disponivel
            from variacoes v
            left join estoque_saldos s on s.tenant_id = v.tenant_id and s.variacao_id = v.id
            where v.tenant_id = p.tenant_id and v.produto_id = p.id and v.excluido_em is null
          ) agg on true
          left join lateral (
            select i.id, i.versao, i.larguras from imagens_produto i
            where i.tenant_id = p.tenant_id and i.produto_id = p.id
              and i.status = 'pronta' and i.excluido_em is null
            order by i.ordem, i.created_at limit 1
          ) img on true
          where ${sql.join(filtros, sql` and `)}
          order by ${ordem}
          limit ${consulta.porPagina} offset ${deslocamento}`)
        ).rows,
    );

    return {
      itens: linhas.map((l) => ({
        id: l.id,
        nome: l.nome,
        slug: l.slug,
        marca: l.marca,
        status: l.status,
        precoAPartirDeCentavos: l.preco_minimo,
        totalVariacoes: l.total_variacoes,
        estoqueDisponivel: l.estoque_disponivel,
        miniaturaUrl:
          l.imagem_id && l.imagem_versao
            ? (versoesPublicas(
                this.config.IMAGENS_URL_PUBLICA,
                {
                  tenantId: l.tenant_id,
                  produtoId: l.id,
                  imagemId: l.imagem_id,
                  versao: l.imagem_versao,
                },
                l.imagem_larguras ?? [],
              )[0]?.url ?? null)
            : null,
        pendenciasFiscais: pendenciasFiscais({
          ncm: l.ncm,
          origem: l.origem,
          cfopPadrao: l.cfop_padrao,
          cstCsosn: l.cst_csosn,
        }),
        atualizadoEm: new Date(l.updated_at).toISOString(),
      })),
      total: linhas[0]?.total ?? 0,
      pagina: consulta.pagina,
      porPagina: consulta.porPagina,
    };
  }

  /**
   * Leitura para a vitrine (GET /vitrine/produtos/:slug). Produto ativo pelo slug, ou o slug atual
   * quando o pedido veio por um slug antigo (a loja responde 301).
   */
  async buscarAtivoPorSlug(
    slug: string,
  ): Promise<{ produto: ProdutoLojaResposta } | { redirecionarPara: string } | null> {
    return this.banco.transacao(async (tx) => {
      const [atual] = await tx
        .select({ id: produtos.id })
        .from(produtos)
        .where(
          and(eq(produtos.slug, slug), eq(produtos.status, 'ativo'), isNull(produtos.excluidoEm)),
        );
      if (atual) {
        const produto = await this.carregar(tx, atual.id);
        return produto ? { produto: paraLoja(produto) } : null;
      }
      const [antigo] = await tx
        .select({ slug: produtos.slug })
        .from(slugRedirecionamentos)
        .innerJoin(
          produtos,
          and(
            eq(produtos.tenantId, slugRedirecionamentos.tenantId),
            eq(produtos.id, slugRedirecionamentos.produtoId),
          ),
        )
        .where(
          and(
            eq(slugRedirecionamentos.slugAntigo, slug),
            eq(produtos.status, 'ativo'),
            isNull(produtos.excluidoEm),
          ),
        );
      return antigo ? { redirecionarPara: antigo.slug } : null;
    });
  }

  // ---------------------------------------------------------------- escrita

  async criar(entrada: CriarProdutoEntrada): Promise<ProdutoPainelResposta> {
    if (entrada.variacoes.some((v) => v.estoqueInicial > 0)) this.exigir('estoque.ajustar');
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        await this.conferirCategorias(tx, entrada.categoriaIds);
        const slug = entrada.slug ?? (await this.slugDisponivel(tx, gerarSlug(entrada.nome)));
        const [produto] = await tx
          .insert(produtos)
          .values({
            tenantId,
            nome: entrada.nome,
            slug,
            descricao: entrada.descricao ?? null,
            marca: entrada.marca ?? null,
            status: 'rascunho',
            ncm: entrada.ncm ?? null,
            cest: entrada.cest ?? null,
            origem: entrada.origem ?? null,
            unidade: entrada.unidade ?? 'UN',
            cfopPadrao: entrada.cfopPadrao ?? null,
            cstCsosn: entrada.cstCsosn ?? null,
          })
          .returning();
        await this.trocarCategorias(tx, tenantId, produto!.id, entrada.categoriaIds);
        await this.liberarSlug(tx, slug, produto!.id);

        // Sem variações, a "Única" (sem valores): preço zero, o produto fica em rascunho.
        const lista: VariacaoEntrada[] =
          entrada.variacoes.length > 0
            ? entrada.variacoes
            : [{ precoCentavos: 0, valorIds: [], ativa: true, estoqueInicial: 0 }];
        await this.inserirVariacoes(tx, tenantId, produto!.id, slug, lista);

        if (entrada.status === 'ativo') {
          await this.publicar(tx, produto!.id);
        }
        await gravarEventoOutbox(tx, {
          tenantId,
          tipo: 'produto.criado',
          agregadoId: produto!.id,
          dados: { produtoId: produto!.id },
          chaveIdempotencia: `produto.criado:${produto!.id}`,
        });
        return (await this.carregar(tx, produto!.id))!;
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  async atualizar(id: string, entrada: AtualizarProdutoEntrada): Promise<ProdutoPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        const atual = await this.travarProduto(tx, id);
        if (entrada.categoriaIds) await this.conferirCategorias(tx, entrada.categoriaIds);

        const { categoriaIds, status, ...campos } = entrada;
        const [alterado] = await tx
          .update(produtos)
          .set({
            ...campos,
            // "rascunho" despublica (ou desarquiva); "ativo" passa pela conferência de publicar().
            status: status === 'rascunho' ? 'rascunho' : atual.status,
            updatedAt: sql`now()`,
          })
          .where(eq(produtos.id, id))
          .returning();
        if (categoriaIds) await this.trocarCategorias(tx, tenantId, id, categoriaIds);
        if (entrada.slug && entrada.slug !== atual.slug) {
          await this.liberarSlug(tx, entrada.slug, id);
          // Sem UPDATE para o app: um redirecionamento antigo com este slug é trocado pelo novo.
          await tx
            .delete(slugRedirecionamentos)
            .where(eq(slugRedirecionamentos.slugAntigo, atual.slug));
          await tx
            .insert(slugRedirecionamentos)
            .values({ tenantId, slugAntigo: atual.slug, produtoId: id });
        }
        if (status === 'ativo') await this.publicar(tx, id);
        await this.eventoAtualizado(tx, tenantId, id, alterado!.updatedAt);
        return (await this.carregar(tx, id))!;
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  /** Arquivar é idempotente: arquivar de novo devolve o produto sem novo evento. */
  async arquivar(id: string): Promise<ProdutoPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const atual = await this.travarProduto(tx, id);
      if (atual.status !== 'arquivado') {
        const [arquivado] = await tx
          .update(produtos)
          .set({ status: 'arquivado' })
          .where(eq(produtos.id, id))
          .returning();
        await gravarEventoOutbox(tx, {
          tenantId,
          tipo: 'produto.arquivado',
          agregadoId: id,
          dados: { produtoId: id },
          chaveIdempotencia: `produto.arquivado:${id}:${arquivado!.updatedAt.toISOString()}`,
        });
        await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
          acao: 'produto.arquivado',
          alvo: `produto:${id}`,
          dados: { status_anterior: atual.status, status_novo: 'arquivado' },
        });
      }
      return (await this.carregar(tx, id))!;
    });
  }

  /**
   * Cria as combinações que faltam (as existentes ficam como estão). A "Única" sem saldo é
   * removida (exclusão lógica); com saldo, só é desativada, para o lojista decidir o que fazer.
   */
  async gerarMatriz(id: string, entrada: GerarMatrizEntrada): Promise<ProdutoPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        const produto = await this.travarProduto(tx, id);
        const todosValorIds = entrada.opcoes.flatMap((o) => o.valorIds);
        const valores = await tx
          .select({ id: opcaoValores.id, opcaoId: opcaoValores.opcaoId, valor: opcaoValores.valor })
          .from(opcaoValores)
          .where(inArray(opcaoValores.id, todosValorIds));
        const porId = new Map(valores.map((v) => [v.id, v]));
        for (const opcao of entrada.opcoes) {
          for (const valorId of opcao.valorIds) {
            if (porId.get(valorId)?.opcaoId !== opcao.opcaoId) {
              throw new UnprocessableEntityException({
                mensagem: 'Valor que não pertence à opção informada.',
              });
            }
          }
        }

        const existentes = await tx
          .select()
          .from(variacoes)
          .where(and(eq(variacoes.produtoId, id), isNull(variacoes.excluidoEm)));
        const assinaturas = new Set(existentes.map((v) => v.assinatura));
        const novas = combinacoes(entrada.opcoes.map((o) => o.valorIds)).filter(
          (combinacao) => !assinaturas.has(assinatura(combinacao)),
        );
        const unica = existentes.find((v) => v.assinatura === '');
        const restantes = existentes.length - (unica ? 1 : 0);
        if (restantes + novas.length > MAXIMO_VARIACOES_POR_PRODUTO) {
          throw new UnprocessableEntityException({
            mensagem: `No máximo ${MAXIMO_VARIACOES_POR_PRODUTO} variações por produto.`,
          });
        }
        if (novas.length === 0) return (await this.carregar(tx, id))!;

        if (unica) await this.aposentarUnica(tx, unica);
        await this.inserirVariacoes(
          tx,
          tenantId,
          id,
          produto.slug,
          novas.map((valorIds) => ({
            ...entrada.padrao,
            valorIds,
            ativa: true,
            estoqueInicial: 0,
          })),
          existentes.length,
        );
        // Variações novas sem peso ou preço não podem deixar um produto ativo incompleto.
        if (produto.status === 'ativo') await this.publicar(tx, id);
        const [tocado] = await tx
          .update(produtos)
          .set({ updatedAt: sql`now()` })
          .where(eq(produtos.id, id))
          .returning({ updatedAt: produtos.updatedAt });
        await this.eventoAtualizado(tx, tenantId, id, tocado!.updatedAt);
        return (await this.carregar(tx, id))!;
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  async atualizarVariacao(
    variacaoId: string,
    entrada: AtualizarVariacaoEntrada,
  ): Promise<VariacaoPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        const [atual] = await tx
          .select()
          .from(variacoes)
          .where(and(eq(variacoes.id, variacaoId), isNull(variacoes.excluidoEm)))
          .for('no key update');
        if (!atual) throw new NotFoundException();
        this.conferirPromocional(atual, entrada);
        // updatedAt garante um SET mesmo com corpo vazio (o gatilho também o atualiza).
        await tx
          .update(variacoes)
          .set({ ...entrada, updatedAt: new Date() })
          .where(eq(variacoes.id, variacaoId));
        await this.depoisDeMudarVariacoes(tx, tenantId, [atual.produtoId]);
        const lista = await carregarVariacoes(tx, atual.produtoId);
        return lista.find((v) => v.id === variacaoId)!;
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  /**
   * Preço e saldo de várias variações. As linhas são travadas em ordem de id (evita deadlock entre
   * duas edições em massa). Saldo é absoluto: repetir a mesma edição não gera movimentação.
   */
  async edicaoEmMassa(entrada: EdicaoMassaVariacoesEntrada): Promise<VariacaoPainelResposta[]> {
    if (entrada.itens.some((i) => i.disponivel !== undefined)) this.exigir('estoque.ajustar');
    const tenantId = this.contexto.tenantIdObrigatorio();
    const ids = [...new Set(entrada.itens.map((i) => i.variacaoId))].sort();
    if (ids.length !== entrada.itens.length) {
      throw new UnprocessableEntityException({ mensagem: 'Cada variação aparece uma vez.' });
    }
    return this.banco.transacao(async (tx) => {
      const travadas = await tx
        .select()
        .from(variacoes)
        .where(and(inArray(variacoes.id, ids), isNull(variacoes.excluidoEm)))
        .orderBy(asc(variacoes.id))
        // 'no key update' não conflita com a FK das movimentações de estoque (evita deadlock).
        .for('no key update');
      if (travadas.length !== ids.length) throw new NotFoundException();
      const porId = new Map(travadas.map((v) => [v.id, v]));

      for (const item of [...entrada.itens].sort((a, b) =>
        a.variacaoId.localeCompare(b.variacaoId),
      )) {
        const atual = porId.get(item.variacaoId)!;
        const precos = {
          ...(item.precoCentavos !== undefined && { precoCentavos: item.precoCentavos }),
          ...(item.precoPromocionalCentavos !== undefined && {
            precoPromocionalCentavos: item.precoPromocionalCentavos,
          }),
        };
        if (Object.keys(precos).length > 0) {
          this.conferirPromocional(atual, precos);
          await tx.update(variacoes).set(precos).where(eq(variacoes.id, item.variacaoId));
        }
        if (item.disponivel !== undefined) {
          await this.estoque.definirDisponivel(tx, tenantId, item.variacaoId, item.disponivel, {
            origem: 'painel',
          });
        }
      }
      const produtoIds = [...new Set(travadas.map((v) => v.produtoId))];
      await this.depoisDeMudarVariacoes(tx, tenantId, produtoIds);
      const resultado: VariacaoPainelResposta[] = [];
      for (const produtoId of produtoIds) {
        resultado.push(...(await carregarVariacoes(tx, produtoId)).filter((v) => porId.has(v.id)));
      }
      return resultado;
    });
  }

  // ---------------------------------------------------------------- apoio

  private exigir(permissao: PermissaoLojista): void {
    const ator = this.contexto.atual()?.ator;
    if (ator?.tipo !== 'lojista' || !lojistaPode(ator.papel, permissao)) {
      throw new ForbiddenException();
    }
  }

  private async travarProduto(tx: Transacao, id: string) {
    const [produto] = await tx
      .select()
      .from(produtos)
      .where(and(eq(produtos.id, id), isNull(produtos.excluidoEm)))
      .for('update');
    if (!produto) throw new NotFoundException();
    return produto;
  }

  /** Recusa (422) publicar com variação ativa incompleta; senão marca como ativo. */
  private async publicar(tx: Transacao, id: string): Promise<void> {
    const pendencias = pendenciasPublicacao(await carregarVariacoes(tx, id));
    if (pendencias.length > 0) {
      throw new UnprocessableEntityException({ mensagem: MENSAGEM_PUBLICACAO, pendencias });
    }
    await tx.update(produtos).set({ status: 'ativo' }).where(eq(produtos.id, id));
  }

  /** Produto ativo não pode ficar incompleto por uma edição de variação; e o evento sai. */
  private async depoisDeMudarVariacoes(tx: Transacao, tenantId: string, produtoIds: string[]) {
    for (const produtoId of produtoIds) {
      const [produto] = await tx
        .update(produtos)
        .set({ updatedAt: sql`now()` })
        .where(eq(produtos.id, produtoId))
        .returning({ status: produtos.status, updatedAt: produtos.updatedAt });
      if (produto?.status === 'ativo') {
        const pendencias = pendenciasPublicacao(await carregarVariacoes(tx, produtoId));
        if (pendencias.length > 0) {
          throw new UnprocessableEntityException({ mensagem: MENSAGEM_PUBLICACAO, pendencias });
        }
      }
      await this.eventoAtualizado(tx, tenantId, produtoId, produto!.updatedAt);
    }
  }

  private conferirPromocional(
    atual: LinhaVariacao,
    mudanca: { precoCentavos?: number; precoPromocionalCentavos?: number | null },
  ): void {
    const preco = mudanca.precoCentavos ?? atual.precoCentavos;
    const promocional =
      mudanca.precoPromocionalCentavos !== undefined
        ? mudanca.precoPromocionalCentavos
        : atual.precoPromocionalCentavos;
    if (promocional !== null && promocional >= preco) {
      throw new UnprocessableEntityException({
        mensagem: 'O preço promocional deve ser menor que o preço.',
      });
    }
  }

  private eventoAtualizado(tx: Transacao, tenantId: string, id: string, quando: Date) {
    return gravarEventoOutbox(tx, {
      tenantId,
      tipo: 'produto.atualizado',
      agregadoId: id,
      dados: { produtoId: id },
      chaveIdempotencia: `produto.atualizado:${id}:${quando.toISOString()}`,
    });
  }

  /** Categorias de outra loja ou inexistentes: 422 (antes que a FK composta recuse). */
  private async conferirCategorias(tx: Transacao, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const achadas = await tx
      .select({ id: categorias.id })
      .from(categorias)
      .where(inArray(categorias.id, ids));
    if (achadas.length !== new Set(ids).size) {
      throw new UnprocessableEntityException({ mensagem: 'Categoria não encontrada.' });
    }
  }

  private async trocarCategorias(tx: Transacao, tenantId: string, id: string, ids: string[]) {
    await tx.delete(produtoCategorias).where(eq(produtoCategorias.produtoId, id));
    if (ids.length > 0) {
      await tx
        .insert(produtoCategorias)
        .values([...new Set(ids)].map((categoriaId) => ({ tenantId, produtoId: id, categoriaId })));
    }
  }

  /** Slug livre na loja: não pode ser o slug atual de outro produto. */
  private async slugDisponivel(tx: Transacao, base: string): Promise<string> {
    const raiz = base || 'produto';
    const linhas = await tx
      .select({ slug: produtos.slug })
      .from(produtos)
      .where(or(eq(produtos.slug, raiz), like(produtos.slug, `${escaparLike(raiz)}-%`)));
    return slugLivre(raiz, new Set(linhas.map((l) => l.slug)));
  }

  /**
   * O slug atual de um produto tem prioridade sobre um redirecionamento: ao assumir um slug que era
   * antigo (de outro produto ou dele mesmo), o redirecionamento é removido.
   */
  private async liberarSlug(tx: Transacao, slug: string, produtoId: string): Promise<void> {
    const [outro] = await tx
      .select({ id: produtos.id })
      .from(produtos)
      .where(and(eq(produtos.slug, slug), sql`${produtos.id} <> ${produtoId}`));
    if (outro) {
      throw new ConflictException({ mensagem: 'Já existe um produto com este endereço (slug).' });
    }
    await tx.delete(slugRedirecionamentos).where(eq(slugRedirecionamentos.slugAntigo, slug));
  }

  private async aposentarUnica(tx: Transacao, unica: LinhaVariacao): Promise<void> {
    const semSaldo = await this.estoque.semSaldo(tx, unica.tenantId, unica.id);
    await tx
      .update(variacoes)
      .set(semSaldo ? { excluidoEm: sql`now()`, ativa: false } : { ativa: false })
      .where(eq(variacoes.id, unica.id));
  }

  /** Insere variações com valores, SKU (informado ou gerado) e saldo inicial. */
  private async inserirVariacoes(
    tx: Transacao,
    tenantId: string,
    produtoId: string,
    slug: string,
    lista: VariacaoEntrada[],
    ordemInicial = 0,
  ): Promise<void> {
    const valorIds = [...new Set(lista.flatMap((v) => v.valorIds))];
    const valores =
      valorIds.length > 0
        ? await tx
            .select({
              id: opcaoValores.id,
              opcaoId: opcaoValores.opcaoId,
              valor: opcaoValores.valor,
            })
            .from(opcaoValores)
            .where(inArray(opcaoValores.id, valorIds))
        : [];
    const porId = new Map(valores.map((v) => [v.id, v]));
    if (porId.size !== valorIds.length) {
      throw new UnprocessableEntityException({ mensagem: 'Valor de opção não encontrado.' });
    }
    const assinaturas = new Set<string>();
    for (const v of lista) {
      const opcoesDaVariacao = v.valorIds.map((id) => porId.get(id)!.opcaoId);
      if (new Set(opcoesDaVariacao).size !== opcoesDaVariacao.length) {
        throw new UnprocessableEntityException({
          mensagem: 'Uma variação tem no máximo um valor por opção.',
        });
      }
      const chave = assinatura(v.valorIds);
      if (assinaturas.has(chave)) {
        throw new UnprocessableEntityException({ mensagem: 'Combinação repetida.' });
      }
      assinaturas.add(chave);
    }

    const prefixo = skuLivre(slug, [], new Set()).slice(0, 20);
    const ocupados = new Set(
      (
        await tx
          .select({ sku: variacoes.sku })
          .from(variacoes)
          .where(and(like(variacoes.sku, `${escaparLike(prefixo)}%`), isNull(variacoes.excluidoEm)))
      ).map((l) => l.sku),
    );

    for (const [indice, v] of lista.entries()) {
      const sku =
        v.sku ??
        skuLivre(
          slug,
          v.valorIds.map((id) => porId.get(id)!.valor),
          ocupados,
        );
      ocupados.add(sku);
      const [nova] = await tx
        .insert(variacoes)
        .values({
          tenantId,
          produtoId,
          sku,
          precoCentavos: v.precoCentavos,
          precoPromocionalCentavos: v.precoPromocionalCentavos ?? null,
          custoCentavos: v.custoCentavos ?? null,
          gtin: v.gtin ?? null,
          pesoG: v.pesoG ?? null,
          alturaMm: v.alturaMm ?? null,
          larguraMm: v.larguraMm ?? null,
          comprimentoMm: v.comprimentoMm ?? null,
          ativa: v.ativa,
          assinatura: assinatura(v.valorIds),
          ordem: ordemInicial + indice,
        })
        .returning({ id: variacoes.id });
      if (v.valorIds.length > 0) {
        await tx.insert(variacaoValores).values(
          v.valorIds.map((opcaoValorId) => ({
            tenantId,
            variacaoId: nova!.id,
            opcaoId: porId.get(opcaoValorId)!.opcaoId,
            opcaoValorId,
          })),
        );
      }
      await this.estoque.iniciar(tx, tenantId, nova!.id, v.estoqueInicial);
    }
  }
}
