import { type ImagemAparenciaResposta, srcsetDaImagem } from '@ecommerce/contratos';
import { ROTULO_STATUS_IMAGEM } from '../../../lib/textos';

/**
 * Imagem da aparência com as versões geradas pelo worker (export estático, sem otimizador). Antes
 * de pronta, mostra a situação no lugar da imagem.
 */
export function ImagemTema({
  imagem,
  alt,
  tamanhos,
  className,
}: {
  imagem: ImagemAparenciaResposta | undefined;
  alt: string;
  tamanhos: string;
  className?: string;
}) {
  const maior = imagem?.versoes.at(-1);
  if (!imagem || imagem.status !== 'pronta' || !maior) {
    return (
      <span className={['imagem-indisponivel', className].filter(Boolean).join(' ')}>
        {imagem ? `${ROTULO_STATUS_IMAGEM[imagem.status]}…` : 'Imagem indisponível'}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className={className}
      src={maior.url}
      srcSet={srcsetDaImagem(imagem)}
      sizes={tamanhos}
      alt={alt}
      loading="lazy"
      decoding="async"
    />
  );
}
