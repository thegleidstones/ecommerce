import { caminhoDoLink } from '@ecommerce/contratos';
import { Imagem } from '@ecommerce/ui';
import Link from 'next/link';
import { GradeProdutos } from '../../componentes/cartao-produto';
import { exigirLoja, listarProdutos } from '../../lib/api-vitrine';

export default async function Inicio() {
  const contexto = await exigirLoja();
  const recentes = await listarProdutos(contexto, { ordem: 'recentes', porPagina: 12 });
  const { banners } = contexto.loja.tema;

  return (
    <>
      {banners.length > 0 ? (
        <section className="banners" aria-label="Destaques">
          {banners.map((banner, indice) => {
            const conteudo = (
              <>
                <Imagem
                  versoes={banner.imagem.versoes}
                  alt={banner.textoAlternativo ?? banner.titulo ?? ''}
                  tamanhos="100vw"
                  prioritaria={indice === 0}
                />
                {banner.titulo || banner.subtitulo ? (
                  <span className="banner__texto">
                    {banner.titulo ? <span className="banner__titulo">{banner.titulo}</span> : null}
                    {banner.subtitulo ? (
                      <span className="banner__subtitulo">{banner.subtitulo}</span>
                    ) : null}
                  </span>
                ) : null}
              </>
            );
            return banner.link ? (
              <Link key={indice} href={caminhoDoLink(banner.link)} className="banner">
                {conteudo}
              </Link>
            ) : (
              <div key={indice} className="banner">
                {conteudo}
              </div>
            );
          })}
        </section>
      ) : null}
      <h1>Novidades</h1>
      <GradeProdutos produtos={recentes?.itens ?? []} />
    </>
  );
}
