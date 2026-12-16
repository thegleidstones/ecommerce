import {
  listarProdutosVitrineConsultaSchema,
  ORDENS_VITRINE,
  type ListarProdutosVitrineConsulta,
  type OrdemVitrine,
} from '@ecommerce/contratos';

export const ROTULOS_ORDEM: Readonly<Record<OrdemVitrine, string>> = {
  recentes: 'Mais recentes',
  menor_preco: 'Menor preço',
  maior_preco: 'Maior preço',
};

export const ORDENS = ORDENS_VITRINE;

/** Produtos por página na vitrine. */
export const POR_PAGINA = 24;

type Parametros = Record<string, string | string[] | undefined>;

function primeiro(valor: string | string[] | undefined): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}

/**
 * `ordem` e `pagina` da URL, pelo schema do contrato. Valor inválido cai no padrão, em vez de um
 * erro para quem só mexeu na URL.
 */
export function consultaDaUrl(
  parametros: Parametros,
): Pick<ListarProdutosVitrineConsulta, 'ordem' | 'pagina'> {
  const ordem = listarProdutosVitrineConsultaSchema.shape.ordem.safeParse(
    primeiro(parametros.ordem),
  );
  const pagina = listarProdutosVitrineConsultaSchema.shape.pagina.safeParse(
    primeiro(parametros.pagina),
  );
  return {
    ordem: ordem.success ? ordem.data : 'recentes',
    pagina: pagina.success ? pagina.data : 1,
  };
}

/** Link da lista mantendo a ordem; página 1 e ordem padrão ficam fora da URL. */
export function linkDaLista(base: string, ordem: OrdemVitrine, pagina: number): string {
  const partes: string[] = [];
  if (ordem !== 'recentes') partes.push(`ordem=${ordem}`);
  if (pagina > 1) partes.push(`pagina=${pagina}`);
  return partes.length > 0 ? `${base}?${partes.join('&')}` : base;
}
