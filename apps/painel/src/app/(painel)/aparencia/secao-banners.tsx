'use client';

import { type CategoriaResposta, MAXIMO_BANNERS } from '@ecommerce/contratos';
import { Controller } from 'react-hook-form';
import { Botao } from '../../../componentes/botao';
import type { ClienteApi } from '../../../lib/api';
import { Campo } from '../../../componentes/campo';
import { textoOuNulo } from '../../../lib/formatos';
import { ImagemTema } from './imagem-tema';
import { LinkBanner } from './link-banner';
import type { BannersTema, FormularioTema, MapaImagens } from './tipos';

/** Erro do link: no próprio link (tipo) ou no slug. */
function erroDoLink(erro: unknown): string | undefined {
  const e = erro as { message?: string; slug?: { message?: string } } | undefined;
  return e?.slug?.message ?? e?.message;
}

export function SecaoBanners({
  api,
  formulario,
  banners,
  imagens,
  categorias,
}: {
  api: ClienteApi;
  formulario: FormularioTema;
  banners: BannersTema;
  imagens: MapaImagens;
  categorias: readonly CategoriaResposta[];
}) {
  const erros = formulario.formState.errors.banners;
  const { fields, move, remove } = banners;

  return (
    <section className="secao" aria-labelledby="titulo-banners">
      <h2 id="titulo-banners">Banners da página inicial</h2>
      <p className="dica" style={{ marginBottom: 'var(--espaco-4)' }}>
        Até {MAXIMO_BANNERS} banners, mostrados nesta ordem. Para adicionar, use “Usar em banner”
        numa imagem acima.
      </p>
      {erros?.message ? <p className="campo-erro">{erros.message}</p> : null}
      {fields.length === 0 ? (
        <p>Nenhum banner.</p>
      ) : (
        <ol className="banners">
          {fields.map((campo, indice) => {
            const erro = erros?.[indice];
            const prefixo = `banner-${campo.id}`;
            const numero = indice + 1;
            return (
              <li key={campo.id} className="banner-cartao">
                <fieldset className="grupo">
                  <legend>Banner {numero}</legend>
                  <div className="banner-conteudo">
                    <div className="banner-miniatura">
                      <ImagemTema
                        imagem={imagens.get(campo.imagemId)}
                        alt={`Imagem do banner ${numero}`}
                        tamanhos="12rem"
                      />
                    </div>
                    <div className="pilha">
                      <Campo
                        id={`${prefixo}-titulo`}
                        rotulo="Título (opcional)"
                        erro={erro?.titulo?.message}
                      >
                        {(a) => (
                          <input
                            {...a}
                            type="text"
                            maxLength={80}
                            {...formulario.register(`banners.${indice}.titulo`, {
                              setValueAs: textoOuNulo,
                            })}
                          />
                        )}
                      </Campo>
                      <Campo
                        id={`${prefixo}-subtitulo`}
                        rotulo="Subtítulo (opcional)"
                        erro={erro?.subtitulo?.message}
                      >
                        {(a) => (
                          <input
                            {...a}
                            type="text"
                            maxLength={160}
                            {...formulario.register(`banners.${indice}.subtitulo`, {
                              setValueAs: textoOuNulo,
                            })}
                          />
                        )}
                      </Campo>
                      <Campo
                        id={`${prefixo}-alt`}
                        rotulo="Texto alternativo"
                        dica="Descreva a imagem para quem usa leitor de tela. Sem título, ele é o único texto do banner."
                        erro={erro?.textoAlternativo?.message}
                      >
                        {(a) => (
                          <input
                            {...a}
                            type="text"
                            maxLength={200}
                            {...formulario.register(`banners.${indice}.textoAlternativo`, {
                              setValueAs: textoOuNulo,
                            })}
                          />
                        )}
                      </Campo>
                      <Controller
                        control={formulario.control}
                        name={`banners.${indice}.link`}
                        render={({ field }) => (
                          <LinkBanner
                            api={api}
                            id={`${prefixo}-link`}
                            valor={field.value}
                            aoMudar={field.onChange}
                            categorias={categorias}
                            erro={erroDoLink(erro?.link)}
                          />
                        )}
                      />
                    </div>
                  </div>
                  <div className="linha" style={{ marginTop: 'var(--espaco-3)' }}>
                    <Botao
                      disabled={indice === 0}
                      onClick={() => move(indice, indice - 1)}
                      aria-label={`Mover banner ${numero} para antes`}
                    >
                      ↑ Antes
                    </Botao>
                    <Botao
                      disabled={indice === fields.length - 1}
                      onClick={() => move(indice, indice + 1)}
                      aria-label={`Mover banner ${numero} para depois`}
                    >
                      ↓ Depois
                    </Botao>
                    <Botao
                      variante="perigo"
                      onClick={() => remove(indice)}
                      aria-label={`Tirar banner ${numero}`}
                    >
                      Tirar
                    </Botao>
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
