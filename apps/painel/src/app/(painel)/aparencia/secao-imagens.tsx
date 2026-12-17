'use client';

import {
  type ImagemAparenciaResposta,
  LIMITE_IMAGENS_APARENCIA,
  MAXIMO_BANNERS,
  type Tema,
  TIPOS_IMAGEM,
} from '@ecommerce/contratos';
import { type ChangeEvent, useEffect, useState } from 'react';
import { Aviso } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { type ClienteApi, ErroApi, mensagemDeErro } from '../../../lib/api';
import {
  type DestinoEnvioAparencia,
  enviarImagemAparencia,
  excluirImagemAparencia,
  imagemEmUso,
  pedidoDeEnvioAparencia,
} from '../../../lib/aparencia';
import { ErroEnvioArquivo } from '../../../lib/imagens';
import { ROTULO_STATUS_IMAGEM } from '../../../lib/textos';
import { ImagemTema } from './imagem-tema';
import type { ValoresTema } from './tipos';

/** Relê a lista a cada 2 s enquanto houver imagem enviando ou processando (até 2 minutos). */
const INTERVALO_MS = 2000;
const MAXIMO_TENTATIVAS = 60;
const TAMANHOS = '(min-width: 1100px) 12rem, (min-width: 768px) 30vw, 50vw';

interface Envio {
  chave: string;
  nome: string;
  progresso: number;
  erro?: string;
}

const dataCurta = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

export function SecaoImagens({
  api,
  imagens,
  valores,
  rascunho,
  publicado,
  podeEditar,
  recarregar,
  aoUsarLogo,
  aoAdicionarBanner,
}: {
  api: ClienteApi;
  imagens: ImagemAparenciaResposta[];
  valores: ValoresTema;
  rascunho: Tema;
  publicado: Tema | null;
  podeEditar: boolean;
  recarregar: () => Promise<ImagemAparenciaResposta[]>;
  aoUsarLogo: (id: string | null) => void;
  aoAdicionarBanner: (id: string) => void;
}) {
  const [envios, setEnvios] = useState<Envio[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [tentativas, setTentativas] = useState(0);
  const [ocupada, setOcupada] = useState<string | null>(null);
  const pendentes = imagens.some((i) => i.status === 'enviando' || i.status === 'processando');
  const noLimite = imagens.length >= LIMITE_IMAGENS_APARENCIA;
  const bannersCheios = valores.banners.length >= MAXIMO_BANNERS;

  useEffect(() => {
    if (!pendentes || tentativas >= MAXIMO_TENTATIVAS) return;
    const espera = setTimeout(() => {
      recarregar()
        .catch(() => undefined)
        .finally(() => setTentativas((n) => n + 1));
    }, INTERVALO_MS);
    return () => clearTimeout(espera);
  }, [pendentes, tentativas, recarregar]);

  function atualizarEnvio(chave: string, mudanca: Partial<Envio>) {
    setEnvios((lista) => lista.map((e) => (e.chave === chave ? { ...e, ...mudanca } : e)));
  }

  async function enviarArquivos(arquivos: File[], destino: DestinoEnvioAparencia) {
    setErro(null);
    const novos = arquivos.map((arquivo, i) => ({
      chave: `${Date.now()}-${i}-${arquivo.name}`,
      nome: arquivo.name,
      progresso: 0,
    }));
    setEnvios((lista) => [...lista.filter((e) => !e.erro && e.progresso < 1), ...novos]);
    for (const [i, arquivo] of arquivos.entries()) {
      const { chave } = novos[i]!;
      const pedido = pedidoDeEnvioAparencia(arquivo);
      if (!pedido.ok) {
        atualizarEnvio(chave, { erro: pedido.mensagem });
        continue;
      }
      try {
        await enviarImagemAparencia({ api }, destino, arquivo, pedido.entrada, (fracao) =>
          atualizarEnvio(chave, { progresso: Math.min(fracao, 0.99) }),
        );
        atualizarEnvio(chave, { progresso: 1 });
      } catch (falha) {
        atualizarEnvio(chave, {
          // Só mensagens nossas: erros do navegador podem citar a URL assinada.
          erro:
            falha instanceof ErroEnvioArquivo
              ? falha.message
              : falha instanceof ErroApi
                ? mensagemDeErro(falha)
                : 'Não foi possível enviar o arquivo.',
        });
      }
    }
    setTentativas(0);
    await recarregar().catch((falha: unknown) => setErro(mensagemDeErro(falha)));
    setEnvios((lista) => lista.filter((e) => e.erro));
  }

  function escolherArquivos(evento: ChangeEvent<HTMLInputElement>) {
    const arquivos = [...(evento.target.files ?? [])];
    evento.target.value = '';
    const vagas = LIMITE_IMAGENS_APARENCIA - imagens.length;
    if (arquivos.length > vagas) {
      setErro(`Cabem mais ${vagas} imagem(ns). Apague as que não usa para enviar outras.`);
      return;
    }
    if (arquivos.length > 0) void enviarArquivos(arquivos, { nova: true });
  }

  async function excluir(imagem: ImagemAparenciaResposta) {
    if (!window.confirm('Excluir esta imagem? Ela sai da galeria da loja.')) return;
    setErro(null);
    setOcupada(imagem.id);
    try {
      await excluirImagemAparencia(api, imagem.id);
      await recarregar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      setOcupada(null);
    }
  }

  return (
    <section className="secao" aria-labelledby="titulo-imagens">
      <h2 id="titulo-imagens">Logo e imagens</h2>
      <p className="dica" style={{ marginBottom: 'var(--espaco-4)' }}>
        Envie aqui o logo e as imagens dos banners. {imagens.length} de {LIMITE_IMAGENS_APARENCIA}{' '}
        imagens.
      </p>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {podeEditar ? (
        <Campo
          id="novas-imagens-aparencia"
          rotulo="Enviar imagens"
          dica={
            noLimite
              ? 'Limite de imagens atingido: apague as que não usa para enviar outras.'
              : 'JPEG, PNG ou WebP, até 15 MB cada. Para banners, use imagens largas (ex.: 1920 × 800).'
          }
        >
          {(a) => (
            <input
              {...a}
              type="file"
              accept={TIPOS_IMAGEM.join(',')}
              multiple
              disabled={noLimite}
              onChange={escolherArquivos}
            />
          )}
        </Campo>
      ) : null}

      {envios.length > 0 ? (
        <ul
          className="cartoes"
          aria-label="Envios em andamento"
          style={{ marginTop: 'var(--espaco-4)' }}
        >
          {envios.map((envio) => (
            <li key={envio.chave} className="cartao">
              <p style={{ margin: 0 }}>{envio.nome}</p>
              {envio.erro ? (
                <p className="campo-erro" role="alert">
                  {envio.erro}
                </p>
              ) : (
                <progress max={1} value={envio.progresso} aria-label={`Enviando ${envio.nome}`} />
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {pendentes ? (
        <p role="status">
          {tentativas >= MAXIMO_TENTATIVAS
            ? 'O processamento está demorando. '
            : 'Gerando as versões das imagens… '}
          {tentativas >= MAXIMO_TENTATIVAS ? (
            <Botao variante="discreto" onClick={() => setTentativas(0)}>
              Verificar de novo
            </Botao>
          ) : null}
        </p>
      ) : null}

      {imagens.length === 0 ? (
        <p style={{ marginTop: 'var(--espaco-4)' }}>Nenhuma imagem ainda.</p>
      ) : (
        <ul className="imagens imagens-aparencia" style={{ marginTop: 'var(--espaco-4)' }}>
          {imagens.map((imagem, indice) => {
            const uso = imagemEmUso(imagem.id, { emEdicao: valores, rascunho, publicado });
            const emUso = uso.emEdicao || uso.rascunho || uso.publicado;
            const ehLogo = valores.logoImagemId === imagem.id;
            const utilizavel = imagem.status !== 'falhou';
            const rotulo = `imagem ${indice + 1}`;
            return (
              <li
                key={imagem.id}
                className="imagem-cartao"
                aria-busy={ocupada === imagem.id || undefined}
              >
                <div className="imagem-quadro">
                  <ImagemTema
                    imagem={imagem}
                    alt={`Imagem ${indice + 1} da aparência`}
                    tamanhos={TAMANHOS}
                  />
                </div>
                <p style={{ margin: 0 }}>
                  <span
                    className={imagem.status === 'falhou' ? 'etiqueta etiqueta-alerta' : 'etiqueta'}
                  >
                    {ROTULO_STATUS_IMAGEM[imagem.status]}
                  </span>{' '}
                  {ehLogo ? <span className="etiqueta etiqueta-sucesso">Logo</span> : null}{' '}
                  <span className="dica">{dataCurta.format(new Date(imagem.criadoEm))}</span>
                </p>
                {imagem.status === 'falhou' ? (
                  <p className="campo-erro">
                    Não foi possível processar. Troque o arquivo ou exclua.
                  </p>
                ) : null}
                {podeEditar ? (
                  <>
                    <div className="linha">
                      {ehLogo ? (
                        <Botao onClick={() => aoUsarLogo(null)}>Remover logo</Botao>
                      ) : (
                        <Botao
                          disabled={!utilizavel}
                          onClick={() => aoUsarLogo(imagem.id)}
                          aria-label={`Usar ${rotulo} como logo`}
                        >
                          Usar como logo
                        </Botao>
                      )}
                      <Botao
                        disabled={!utilizavel || bannersCheios}
                        onClick={() => aoAdicionarBanner(imagem.id)}
                        aria-label={`Adicionar ${rotulo} como banner`}
                      >
                        Usar em banner
                      </Botao>
                      <Botao
                        variante="perigo"
                        disabled={emUso || ocupada !== null}
                        onClick={() => void excluir(imagem)}
                        aria-label={`Excluir ${rotulo}`}
                      >
                        Excluir
                      </Botao>
                    </div>
                    {emUso ? (
                      <p className="dica">
                        {uso.publicado
                          ? 'Está no tema publicado: não pode ser excluída nem trocada. Para trocar, envie outra imagem e use-a no tema.'
                          : 'Está em uso no tema: tire-a do tema e salve antes de excluir.'}
                      </p>
                    ) : null}
                    {!uso.publicado ? (
                      <Campo id={`trocar-${imagem.id}`} rotulo="Trocar arquivo">
                        {(a) => (
                          <input
                            {...a}
                            type="file"
                            accept={TIPOS_IMAGEM.join(',')}
                            disabled={ocupada !== null}
                            onChange={(evento) => {
                              const arquivo = evento.target.files?.[0];
                              evento.target.value = '';
                              if (arquivo) {
                                void enviarArquivos([arquivo], { substituirImagemId: imagem.id });
                              }
                            }}
                          />
                        )}
                      </Campo>
                    ) : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {bannersCheios && podeEditar ? (
        <p className="dica">O tema já tem {MAXIMO_BANNERS} banners, o máximo.</p>
      ) : null}
    </section>
  );
}
