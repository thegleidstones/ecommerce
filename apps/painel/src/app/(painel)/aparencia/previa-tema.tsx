'use client';

import {
  type EstiloTema,
  type Tema,
  TEMA_PADRAO,
  variaveisCssDoTema,
  type VersaoTemaResposta,
} from '@ecommerce/contratos';
import { useState } from 'react';
import { Aviso } from '../../../componentes/aviso';
import { estiloValido, mesmoTema } from '../../../lib/aparencia';
import { ImagemTema } from './imagem-tema';
import type { MapaImagens, ValoresTema } from './tipos';

/** O que a prévia mostra: o formulário, o publicado ou uma versão aberta no histórico. */
export type ModoPrevia = 'rascunho' | 'publicado' | { versao: VersaoTemaResposta };

const PRODUTOS_FICTICIOS = [
  { nome: 'Camiseta básica', preco: 'R$ 59,90' },
  { nome: 'Vestido midi', preco: 'R$ 189,90' },
  { nome: 'Calça de linho', preco: 'R$ 149,90' },
  { nome: 'Bolsa de palha', preco: 'R$ 99,90' },
];

const LINKS_MENU = ['Novidades', 'Roupas', 'Acessórios'];

function Marca({
  tema,
  imagens,
  nomeLoja,
}: {
  tema: ValoresTema;
  imagens: MapaImagens;
  nomeLoja: string;
}) {
  const logo = tema.logoImagemId ? imagens.get(tema.logoImagemId) : undefined;
  if (logo?.status === 'pronta' && logo.versoes.length > 0) {
    return (
      <span className="previa-logo">
        <ImagemTema imagem={logo} alt={nomeLoja} tamanhos="8rem" />
      </span>
    );
  }
  return <span className="previa-nome-loja">{nomeLoja}</span>;
}

/**
 * Maquete da vitrine com o tema: só variáveis CSS inline (as do contrato), nada de <style> nem CSS
 * livre. Não é a loja de verdade: mostra cabeçalho, primeiro banner, cartões e rodapé.
 */
export function PreviaTema({
  modo,
  aoMudarModo,
  emEdicao,
  publicado,
  imagens,
  nomeLoja,
}: {
  modo: ModoPrevia;
  aoMudarModo: (modo: ModoPrevia) => void;
  emEdicao: ValoresTema;
  publicado: Tema | null;
  imagens: MapaImagens;
  nomeLoja: string;
}) {
  const versao = typeof modo === 'object' ? modo.versao : null;
  const tema: ValoresTema =
    versao?.tema ?? (modo === 'rascunho' ? emEdicao : (publicado ?? TEMA_PADRAO));
  const valido = estiloValido(tema);
  // Guarda o último estilo válido: enquanto uma cor está incompleta, a prévia não pisca.
  const [ultimoValido, setUltimoValido] = useState<EstiloTema>(() => valido ?? TEMA_PADRAO);
  if (valido && !mesmoTema(valido, ultimoValido)) setUltimoValido(valido);
  const estilo = valido ?? ultimoValido;
  const banner = tema.banners[0];
  const imagemBanner = banner ? imagens.get(banner.imagemId) : undefined;

  return (
    <section className="secao previa-secao" aria-labelledby="titulo-previa">
      <div className="cabecalho-pagina" style={{ marginBottom: 'var(--espaco-3)' }}>
        <h2 id="titulo-previa" style={{ margin: 0 }}>
          Prévia
        </h2>
        <div className="linha" role="group" aria-label="Tema mostrado na prévia">
          {(['rascunho', 'publicado'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={modo === m ? 'botao botao-primario' : 'botao'}
              aria-pressed={modo === m}
              onClick={() => aoMudarModo(m)}
            >
              {m === 'rascunho' ? 'Em edição' : 'Publicado'}
            </button>
          ))}
        </div>
      </div>
      {versao ? (
        <div className="previa-versao linha" aria-live="polite">
          <p>
            Mostrando a <strong>versão {versao.versao}</strong> do histórico
            {versao.atual ? ' (a publicada agora)' : ''}.
          </p>
          <button type="button" className="botao" onClick={() => aoMudarModo('rascunho')}>
            Fechar
          </button>
        </div>
      ) : null}
      {versao && versao.imagensIndisponiveis > 0 ? (
        <p className="dica">Imagens excluídas não aparecem.</p>
      ) : null}
      {modo === 'publicado' && !publicado ? (
        <p className="dica">Ainda não publicado: a loja usa o tema padrão.</p>
      ) : null}
      {!valido ? (
        <Aviso tipo="alerta">Há cores inválidas: a prévia mostra as últimas cores válidas.</Aviso>
      ) : null}

      <div
        className="previa"
        style={variaveisCssDoTema(estilo)}
        aria-label="Maquete da loja com o tema"
        role="img"
      >
        <header className={`previa-cabecalho previa-cabecalho-${tema.cabecalho}`}>
          <Marca tema={tema} imagens={imagens} nomeLoja={nomeLoja} />
          {tema.cabecalho !== 'minimo' ? (
            <nav className="previa-menu">
              {LINKS_MENU.map((l) => (
                <span key={l}>{l}</span>
              ))}
            </nav>
          ) : null}
          <span className="previa-carrinho">Sacola (2)</span>
        </header>

        {banner ? (
          <div className="previa-banner">
            <ImagemTema
              imagem={imagemBanner}
              alt={banner.textoAlternativo ?? banner.titulo ?? ''}
              tamanhos="(min-width: 1100px) 28rem, 100vw"
              className="previa-banner-imagem"
            />
            {banner.titulo || banner.subtitulo ? (
              <div className="previa-banner-texto">
                {banner.titulo ? <strong className="previa-titulo">{banner.titulo}</strong> : null}
                {banner.subtitulo ? <span>{banner.subtitulo}</span> : null}
                {banner.link ? <span className="previa-botao">Ver agora</span> : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {tema.banners.length > 1 ? (
          <p className="previa-nota">+ {tema.banners.length - 1} banner(s) em seguida</p>
        ) : null}

        <div className="previa-corpo">
          <p className="previa-titulo previa-titulo-secao">Destaques</p>
          <div className="previa-produtos">
            {PRODUTOS_FICTICIOS.map((p) => (
              <div key={p.nome} className="previa-produto">
                <span className="previa-produto-foto" />
                <span>{p.nome}</span>
                <strong>{p.preco}</strong>
                <span className="previa-botao">Comprar</span>
              </div>
            ))}
          </div>
          <p>
            Frete grátis acima de R$ 299. <span className="previa-link">Ver condições</span>
          </p>
        </div>

        <footer className={`previa-rodape previa-rodape-${tema.rodape}`}>
          {tema.rodape === 'minimo' ? (
            <span>{nomeLoja}</span>
          ) : tema.rodape === 'colunas' ? (
            <>
              <span>
                <strong>Loja</strong>
                <span>Sobre</span>
                <span>Contato</span>
              </span>
              <span>
                <strong>Ajuda</strong>
                <span>Trocas</span>
                <span>Entregas</span>
              </span>
              <span>
                <strong>{nomeLoja}</strong>
              </span>
            </>
          ) : (
            <>
              <span>{nomeLoja}</span>
              <span>Sobre · Contato · Trocas · Entregas</span>
            </>
          )}
        </footer>
      </div>
    </section>
  );
}
