import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  listaCategoriasVitrineRespostaSchema,
  listaProdutosVitrineRespostaSchema,
  produtoVitrineRespostaSchema,
  type ImagemLojaResposta,
  type ListaCategoriasVitrineResposta,
  type ListaProdutosVitrineResposta,
  type ListarProdutosVitrineConsulta,
  type OrdemVitrine,
  type ProdutoVitrineResposta,
} from '@ecommerce/contratos';
import { asc, eq, sql, type SQL } from 'drizzle-orm';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { versoesPublicas } from '../../infra/armazenamento/caminhos.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { categorias } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { ProdutosService } from '../catalogo/produtos.service.js';

const ORDENACAO: Record<OrdemVitrine, SQL> = {
  recentes: sql`p.created_at desc, p.id`,
  menor_preco: sql`menor.preco asc nulls last, p.id`,
  maior_preco: sql`menor.preco desc nulls last, p.id`,
};

interface LinhaListagem {
  id: string;
  tenant_id: string;
  nome: string;
  slug: string;
  marca: string | null;
  preco: number | null;
  preco_cheio: number | null;
  em_estoque: boolean;
  imagem_id: string | null;
  imagem_versao: number | null;
  imagem_larguras: number[] | null;
  imagem_ordem: number | null;
  imagem_texto: string | null;
  imagem_valor_id: string | null;
  total: number;
  [coluna: string]: unknown;
}

/**
 * Leituras públicas do catálogo (decisão 0005, fatia 2), sempre na loja do Host (RLS). Só produto
 * "ativo", não excluído e com variação ativa; só imagens prontas. As respostas passam pelos schemas
 * da vitrine (lista do que pode sair) antes de sair.
 */
@Injectable()
export class VitrineCatalogoService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly produtos: ProdutosService,
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
  ) {}

  async listarProdutos(
    consulta: ListarProdutosVitrineConsulta,
  ): Promise<ListaProdutosVitrineResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const linhas = await this.banco.transacao(async (tx) => {
      const filtros = [
        sql`p.tenant_id = ${tenantId}`,
        sql`p.excluido_em is null`,
        sql`p.status = 'ativo'`,
        sql`menor.preco is not null`,
      ];
      if (consulta.categoria) {
        const [categoria] = await tx
          .select({ id: categorias.id })
          .from(categorias)
          .where(eq(categorias.slug, consulta.categoria));
        if (!categoria) throw new NotFoundException('Categoria não encontrada.');
        // A categoria e todas as descendentes (UNION, não UNION ALL: um ciclo não trava a consulta).
        filtros.push(sql`exists (
          with recursive arvore as (
            select c.id from categorias c where c.tenant_id = ${tenantId} and c.id = ${categoria.id}
            union
            select c.id from categorias c join arvore a on c.categoria_pai_id = a.id
             where c.tenant_id = ${tenantId}
          )
          select 1 from produto_categorias pc
           where pc.tenant_id = p.tenant_id and pc.produto_id = p.id
             and pc.categoria_id in (select id from arvore))`);
      }
      const deslocamento = (consulta.pagina - 1) * consulta.porPagina;
      const resultado = await tx.execute<LinhaListagem>(sql`
        select p.id, p.tenant_id, p.nome, p.slug, p.marca,
               menor.preco, menor.preco_cheio,
               exists (
                 select 1 from variacoes v
                   join estoque_saldos s on s.tenant_id = v.tenant_id and s.variacao_id = v.id
                  where v.tenant_id = p.tenant_id and v.produto_id = p.id
                    and v.excluido_em is null and v.ativa and s.disponivel > 0
               ) as em_estoque,
               img.id as imagem_id, img.versao as imagem_versao, img.larguras as imagem_larguras,
               img.ordem as imagem_ordem, img.texto_alternativo as imagem_texto,
               img.opcao_valor_id as imagem_valor_id,
               (count(*) over ())::int as total
          from produtos p
          left join lateral (
            select coalesce(v.preco_promocional_centavos, v.preco_centavos)::int as preco,
                   (case when v.preco_promocional_centavos is not null
                         then v.preco_centavos end)::int as preco_cheio
              from variacoes v
             where v.tenant_id = p.tenant_id and v.produto_id = p.id
               and v.excluido_em is null and v.ativa
             order by 1, v.ordem
             limit 1
          ) menor on true
          left join lateral (
            select i.id, i.versao, i.larguras, i.ordem, i.texto_alternativo, i.opcao_valor_id
              from imagens_produto i
             where i.tenant_id = p.tenant_id and i.produto_id = p.id
               and i.status = 'pronta' and i.excluido_em is null
             order by i.ordem, i.created_at
             limit 1
          ) img on true
         where ${sql.join(filtros, sql` and `)}
         order by ${ORDENACAO[consulta.ordem]}
         limit ${consulta.porPagina} offset ${deslocamento}`);
      return resultado.rows;
    });

    return listaProdutosVitrineRespostaSchema.parse({
      itens: linhas.map((l) => ({
        id: l.id,
        nome: l.nome,
        slug: l.slug,
        marca: l.marca,
        precoAPartirDeCentavos: l.preco,
        precoCheioCentavos: l.preco_cheio,
        emEstoque: l.em_estoque,
        imagem: this.imagemDaLinha(l),
      })),
      total: linhas[0]?.total ?? 0,
      pagina: consulta.pagina,
      porPagina: consulta.porPagina,
    });
  }

  private imagemDaLinha(l: LinhaListagem): ImagemLojaResposta | null {
    if (!l.imagem_id || !l.imagem_versao) return null;
    return {
      id: l.imagem_id,
      ordem: l.imagem_ordem ?? 0,
      textoAlternativo: l.imagem_texto,
      opcaoValorId: l.imagem_valor_id,
      versoes: versoesPublicas(
        this.config.IMAGENS_URL_PUBLICA,
        {
          tenantId: l.tenant_id,
          produtoId: l.id,
          imagemId: l.imagem_id,
          versao: l.imagem_versao,
        },
        l.imagem_larguras ?? [],
      ),
    };
  }

  /**
   * Produto ativo pelo slug. Slug antigo (slug_redirecionamentos) de produto ativo devolve o slug
   * atual. Rascunho, arquivado, excluído ou inexistente: 404 (sem dizer qual).
   */
  async produto(slug: string): Promise<ProdutoVitrineResposta> {
    const achado = await this.produtos.buscarAtivoPorSlug(slug);
    // Sem variação ativa não há o que comprar: some da vitrine como na listagem.
    if (!achado || ('produto' in achado && achado.produto.variacoes.length === 0)) {
      throw new NotFoundException('Produto não encontrado.');
    }
    return produtoVitrineRespostaSchema.parse(
      'produto' in achado
        ? { tipo: 'produto', produto: achado.produto }
        : { tipo: 'redirecionamento', slug: achado.redirecionarPara },
    );
  }

  async categorias(): Promise<ListaCategoriasVitrineResposta> {
    const linhas = await this.banco.transacao((tx) =>
      tx
        .select({
          id: categorias.id,
          nome: categorias.nome,
          slug: categorias.slug,
          categoriaPaiId: categorias.categoriaPaiId,
          ordem: categorias.ordem,
        })
        .from(categorias)
        .orderBy(asc(categorias.ordem), asc(categorias.nome)),
    );
    return listaCategoriasVitrineRespostaSchema.parse({ itens: linhas });
  }
}
