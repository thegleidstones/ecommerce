import { slugSchema } from '@ecommerce/contratos';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { GradeProdutos } from '../../../../componentes/cartao-produto';
import { exigirLoja, listarCategorias, listarProdutos } from '../../../../lib/api-vitrine';
import {
  consultaDaUrl,
  linkDaLista,
  ORDENS,
  POR_PAGINA,
  ROTULOS_ORDEM,
} from '../../../../lib/lista';

interface Props {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function categoriaDaRota(slug: string) {
  if (!slugSchema.safeParse(slug).success) return null;
  const contexto = await exigirLoja();
  const categoria = (await listarCategorias(contexto)).find((c) => c.slug === slug);
  return categoria ? { contexto, categoria } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const encontrada = await categoriaDaRota((await params).slug);
  return encontrada ? { title: encontrada.categoria.nome } : {};
}

export default async function PaginaCategoria({ params, searchParams }: Props) {
  const encontrada = await categoriaDaRota((await params).slug);
  if (!encontrada) notFound();
  const { contexto, categoria } = encontrada;
  const { ordem, pagina } = consultaDaUrl(await searchParams);

  const lista = await listarProdutos(contexto, {
    categoria: categoria.slug,
    ordem,
    pagina,
    porPagina: POR_PAGINA,
  });
  if (!lista) notFound();

  const base = `/c/${categoria.slug}`;
  const totalPaginas = Math.max(1, Math.ceil(lista.total / lista.porPagina));

  return (
    <>
      <h1>{categoria.nome}</h1>
      <div className="barra-lista">
        <p className="aviso">
          {lista.total} {lista.total === 1 ? 'produto' : 'produtos'}
        </p>
        <nav aria-label="Ordenar" className="ordem">
          {ORDENS.map((opcao) => (
            <Link
              key={opcao}
              href={linkDaLista(base, opcao, 1)}
              aria-current={opcao === ordem ? 'true' : undefined}
            >
              {ROTULOS_ORDEM[opcao]}
            </Link>
          ))}
        </nav>
      </div>
      <GradeProdutos produtos={lista.itens} />
      {totalPaginas > 1 ? (
        <nav aria-label="Páginas" className="paginacao">
          {pagina > 1 ? (
            <Link href={linkDaLista(base, ordem, pagina - 1)} rel="prev">
              Anterior
            </Link>
          ) : (
            <span />
          )}
          <span className="aviso">
            Página {pagina} de {totalPaginas}
          </span>
          {pagina < totalPaginas ? (
            <Link href={linkDaLista(base, ordem, pagina + 1)} rel="next">
              Próxima
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </>
  );
}
