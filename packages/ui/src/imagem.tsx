import { srcsetDaImagem } from '@ecommerce/contratos';
import { classes } from './formatos.js';

export interface VersaoImagem {
  largura: number;
  url: string;
}

export interface ImagemProps {
  /** Versões prontas, da menor para a maior (contrato das imagens). */
  versoes: VersaoImagem[];
  alt: string;
  /** Atributo sizes. Padrão: largura toda no celular, metade a partir de 48rem. */
  tamanhos?: string;
  /** Imagem principal da página (LCP): carrega já e com prioridade alta. */
  prioritaria?: boolean;
  className?: string;
}

/** `srcset` a partir das versões geradas pelo worker (mesma regra do contrato). */
export function srcsetDasVersoes(versoes: VersaoImagem[]): string {
  return srcsetDaImagem({ versoes });
}

/** Versão para o `src` de reserva: a primeira com pelo menos 800 px, ou a maior. */
export function versaoPadrao(versoes: VersaoImagem[]): VersaoImagem | null {
  return versoes.find((v) => v.largura >= 800) ?? versoes.at(-1) ?? null;
}

export function Imagem({
  versoes,
  alt,
  tamanhos = '(min-width: 48rem) 50vw, 100vw',
  prioritaria = false,
  className,
}: ImagemProps) {
  const padrao = versaoPadrao(versoes);
  if (!padrao) return <span className={classes('ui-imagem', 'ui-imagem--vazia', className)} />;
  return (
    // As versões já foram geradas no tamanho certo pelo worker: sem otimizador do Next.
    <img
      className={classes('ui-imagem', className)}
      src={padrao.url}
      srcSet={srcsetDasVersoes(versoes)}
      sizes={tamanhos}
      alt={alt}
      loading={prioritaria ? 'eager' : 'lazy'}
      fetchPriority={prioritaria ? 'high' : 'auto'}
      decoding="async"
    />
  );
}
