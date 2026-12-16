import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  gerarSlug,
  type AtualizarCategoriaEntrada,
  type CategoriaResposta,
  type CriarCategoriaEntrada,
  type ListaCategoriasResposta,
} from '@ecommerce/contratos';
import { asc, eq, like, or, sql } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import { categorias } from '../../infra/banco/schema/index.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { escaparLike, slugLivre } from './catalogo.regras.js';

type LinhaCategoria = typeof categorias.$inferSelect;

function paraCategoria(c: LinhaCategoria): CategoriaResposta {
  return {
    id: c.id,
    nome: c.nome,
    slug: c.slug,
    categoriaPaiId: c.categoriaPaiId,
    ordem: c.ordem,
  };
}

function traduzirErro(erro: unknown): never {
  if (violouUnicidade(erro, 'categorias_tenant_slug_key')) {
    throw new ConflictException({ mensagem: 'Já existe uma categoria com este endereço (slug).' });
  }
  const causa = (erro as { cause?: unknown } | null)?.cause ?? erro;
  if ((causa as { code?: unknown } | null)?.code === '23503') {
    throw new ConflictException({ mensagem: 'A categoria tem subcategorias: mova-as antes.' });
  }
  throw erro;
}

@Injectable()
export class CategoriasService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async listar(): Promise<ListaCategoriasResposta> {
    const linhas = await this.banco.transacao((tx) =>
      tx.select().from(categorias).orderBy(asc(categorias.ordem), asc(categorias.nome)),
    );
    return { itens: linhas.map(paraCategoria) };
  }

  async criar(entrada: CriarCategoriaEntrada): Promise<CategoriaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        if (entrada.categoriaPaiId) await this.existe(tx, entrada.categoriaPaiId);
        const slug = entrada.slug ?? (await this.slugDisponivel(tx, gerarSlug(entrada.nome)));
        const [criada] = await tx
          .insert(categorias)
          .values({
            tenantId,
            nome: entrada.nome,
            slug,
            categoriaPaiId: entrada.categoriaPaiId ?? null,
            ordem: entrada.ordem,
          })
          .returning();
        return paraCategoria(criada!);
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  async atualizar(id: string, entrada: AtualizarCategoriaEntrada): Promise<CategoriaResposta> {
    try {
      return await this.banco.transacao(async (tx) => {
        await this.existe(tx, id);
        if (entrada.categoriaPaiId) {
          await this.existe(tx, entrada.categoriaPaiId);
          await this.semCiclo(tx, id, entrada.categoriaPaiId);
        }
        const [alterada] = await tx
          .update(categorias)
          .set({ ...entrada, updatedAt: new Date() })
          .where(eq(categorias.id, id))
          .returning();
        return paraCategoria(alterada!);
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  /** Apaga a categoria; os produtos só perdem o vínculo (cascata em produto_categorias). */
  async apagar(id: string): Promise<void> {
    try {
      await this.banco.transacao(async (tx) => {
        const apagadas = await tx
          .delete(categorias)
          .where(eq(categorias.id, id))
          .returning({ id: categorias.id });
        if (apagadas.length === 0) throw new NotFoundException();
      });
    } catch (erro) {
      traduzirErro(erro);
    }
  }

  private async existe(tx: Transacao, id: string): Promise<void> {
    const [achada] = await tx
      .select({ id: categorias.id })
      .from(categorias)
      .where(eq(categorias.id, id));
    if (!achada) throw new NotFoundException();
  }

  /** O novo pai não pode ser a própria categoria nem uma descendente dela. */
  private async semCiclo(tx: Transacao, id: string, novoPaiId: string): Promise<void> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      with recursive acima(id, pai) as (
        select c.id, c.categoria_pai_id from categorias c where c.id = ${novoPaiId}
        union
        select c.id, c.categoria_pai_id from categorias c join acima a on c.id = a.pai
      )
      select id from acima where id = ${id} limit 1`);
    if (rows.length > 0) {
      throw new UnprocessableEntityException({
        mensagem: 'Uma categoria não pode ficar dentro dela mesma.',
      });
    }
  }

  private async slugDisponivel(tx: Transacao, base: string): Promise<string> {
    const raiz = base || 'categoria';
    const linhas = await tx
      .select({ slug: categorias.slug })
      .from(categorias)
      .where(or(eq(categorias.slug, raiz), like(categorias.slug, `${escaparLike(raiz)}-%`)));
    return slugLivre(raiz, new Set(linhas.map((l) => l.slug)));
  }
}
