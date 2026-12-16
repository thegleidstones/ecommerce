'use client';

import {
  type AtualizarImagemEntrada,
  atualizarImagemEntradaSchema,
  gerarSlug,
  type ImagemResposta,
  imagemRespostaSchema,
  type ProdutoPainelResposta,
  srcsetDaImagem,
  TIPOS_IMAGEM,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { type ChangeEvent, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Aviso } from '../../../../componentes/aviso';
import { Botao } from '../../../../componentes/botao';
import { Campo } from '../../../../componentes/campo';
import { api, mensagemDeErro } from '../../../../lib/api';
import { textoOuNulo } from '../../../../lib/formatos';
import { enviarImagem, pedidoDeEnvio } from '../../../../lib/imagens';
import { ROTULO_STATUS_IMAGEM } from '../../../../lib/textos';
import '../../../../lib/validacao';

/** Relê o produto a cada 2 s enquanto houver imagem processando (até 2 minutos). */
const INTERVALO_MS = 2000;
const MAXIMO_TENTATIVAS = 60;
const TAMANHOS = '(min-width: 1100px) 22rem, (min-width: 768px) 45vw, 100vw';

interface Envio {
  chave: string;
  nome: string;
  progresso: number;
  erro?: string;
}

interface Cor {
  id: string;
  nome: string;
}

/** Valores de cor usados nas variações (opção cujo nome tem "cor"); sem ela, todos os valores. */
function coresDoProduto(produto: ProdutoPainelResposta): Cor[] {
  const valores = new Map<string, { nome: string; opcao: string }>();
  for (const variacao of produto.variacoes) {
    for (const v of variacao.valores) valores.set(v.valorId, { nome: v.valor, opcao: v.opcao });
  }
  const todas = [...valores].map(([id, v]) => ({ id, nome: v.nome, opcao: v.opcao }));
  const cores = todas.filter((v) => gerarSlug(v.opcao).split('-').includes('cor'));
  return (cores.length > 0 ? cores : todas).map(({ id, nome }) => ({ id, nome }));
}

function Visualizacao({ imagem, nomeProduto }: { imagem: ImagemResposta; nomeProduto: string }) {
  const maior = imagem.versoes.at(-1);
  if (imagem.status !== 'pronta' || !maior) {
    return <div className="imagem-quadro">{ROTULO_STATUS_IMAGEM[imagem.status]}…</div>;
  }
  return (
    <div className="imagem-quadro">
      {/* Export estático sem otimizador: srcset com as versões geradas pelo worker. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={maior.url}
        srcSet={srcsetDaImagem(imagem)}
        sizes={TAMANHOS}
        alt={imagem.textoAlternativo ?? `Imagem de ${nomeProduto}`}
        loading="lazy"
        decoding="async"
      />
    </div>
  );
}

function TextoAlternativo({
  imagem,
  aoSalvar,
}: {
  imagem: ImagemResposta;
  aoSalvar: (entrada: AtualizarImagemEntrada) => Promise<void>;
}) {
  const formulario = useForm<
    z.input<typeof atualizarImagemEntradaSchema>,
    unknown,
    AtualizarImagemEntrada
  >({
    resolver: zodResolver(atualizarImagemEntradaSchema),
    defaultValues: { textoAlternativo: imagem.textoAlternativo },
  });
  const { errors, isSubmitting, isDirty } = formulario.formState;
  return (
    <form
      noValidate
      className="pilha"
      style={{ gap: 'var(--espaco-2)' }}
      onSubmit={(evento) =>
        void formulario.handleSubmit(async (entrada) => {
          await aoSalvar({ textoAlternativo: entrada.textoAlternativo ?? null });
          formulario.reset({ textoAlternativo: entrada.textoAlternativo ?? null });
        })(evento)
      }
    >
      <Campo
        id={`alt-${imagem.id}`}
        rotulo="Texto alternativo"
        dica="Descreva a imagem para quem usa leitor de tela. Ex.: camiseta azul vista de frente."
        erro={errors.textoAlternativo?.message}
      >
        {(a) => (
          <input
            {...a}
            type="text"
            maxLength={200}
            {...formulario.register('textoAlternativo', { setValueAs: textoOuNulo })}
          />
        )}
      </Campo>
      <div>
        <Botao type="submit" ocupado={isSubmitting} disabled={!isDirty}>
          Salvar texto
        </Botao>
      </div>
    </form>
  );
}

export function SecaoImagens({
  produto,
  podeEditar,
  recarregar,
}: {
  produto: ProdutoPainelResposta;
  podeEditar: boolean;
  recarregar: () => Promise<ProdutoPainelResposta>;
}) {
  const [envios, setEnvios] = useState<Envio[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [corDosEnvios, setCorDosEnvios] = useState('');
  const [tentativas, setTentativas] = useState(0);
  const [ocupada, setOcupada] = useState<string | null>(null);
  const imagens = [...produto.imagens].sort((a, b) => a.ordem - b.ordem);
  const cores = coresDoProduto(produto);
  const processando = imagens.some((i) => i.status === 'processando');

  useEffect(() => {
    if (!processando || tentativas >= MAXIMO_TENTATIVAS) return;
    const espera = setTimeout(() => {
      recarregar()
        .catch(() => undefined)
        .finally(() => setTentativas((n) => n + 1));
    }, INTERVALO_MS);
    return () => clearTimeout(espera);
  }, [processando, tentativas, recarregar]);

  function atualizarEnvio(chave: string, mudanca: Partial<Envio>) {
    setEnvios((lista) => lista.map((e) => (e.chave === chave ? { ...e, ...mudanca } : e)));
  }

  async function enviarArquivos(
    arquivos: File[],
    destino: { produtoId: string } | { substituirImagemId: string },
    opcaoValorId: string | null,
  ) {
    setErro(null);
    const novos = arquivos.map((arquivo, i) => ({
      chave: `${Date.now()}-${i}-${arquivo.name}`,
      nome: arquivo.name,
      progresso: 0,
    }));
    setEnvios((lista) => [...lista.filter((e) => !e.erro && e.progresso < 1), ...novos]);
    for (const [i, arquivo] of arquivos.entries()) {
      const { chave } = novos[i]!;
      const pedido = pedidoDeEnvio(arquivo, { opcaoValorId });
      if (!pedido.ok) {
        atualizarEnvio(chave, { erro: pedido.mensagem });
        continue;
      }
      try {
        await enviarImagem({ api }, destino, arquivo, pedido.entrada, (fracao) =>
          atualizarEnvio(chave, { progresso: Math.min(fracao, 0.99) }),
        );
        atualizarEnvio(chave, { progresso: 1 });
      } catch (falha) {
        atualizarEnvio(chave, {
          erro: falha instanceof Error ? falha.message : mensagemDeErro(falha),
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
    if (arquivos.length > 0) {
      void enviarArquivos(arquivos, { produtoId: produto.id }, corDosEnvios || null);
    }
  }

  async function atualizar(imagem: ImagemResposta, entrada: AtualizarImagemEntrada) {
    setErro(null);
    setOcupada(imagem.id);
    try {
      await api.requisitar(`/painel/imagens/${imagem.id}`, imagemRespostaSchema, {
        metodo: 'PATCH',
        corpo: atualizarImagemEntradaSchema.parse(entrada),
      });
      await recarregar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      setOcupada(null);
    }
  }

  async function mover(indice: number, direcao: -1 | 1) {
    const destino = indice + direcao;
    if (destino < 0 || destino >= imagens.length) return;
    const nova = [...imagens];
    [nova[indice], nova[destino]] = [nova[destino]!, nova[indice]!];
    setErro(null);
    setOcupada(imagens[indice]!.id);
    try {
      for (const [ordem, imagem] of nova.entries()) {
        if (imagem.ordem === ordem) continue;
        await api.requisitar(`/painel/imagens/${imagem.id}`, imagemRespostaSchema, {
          metodo: 'PATCH',
          corpo: atualizarImagemEntradaSchema.parse({ ordem }),
        });
      }
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      await recarregar().catch(() => undefined);
      setOcupada(null);
    }
  }

  async function excluir(imagem: ImagemResposta) {
    if (!window.confirm('Excluir esta imagem?')) return;
    setErro(null);
    setOcupada(imagem.id);
    try {
      await api.executar(`/painel/imagens/${imagem.id}`, { metodo: 'DELETE' });
      await recarregar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      setOcupada(null);
    }
  }

  return (
    <section className="secao" id="secao-imagens" aria-labelledby="titulo-imagens">
      <h2 id="titulo-imagens">Imagens</h2>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {podeEditar ? (
        <div className="grade-campos" style={{ marginBottom: 'var(--espaco-4)' }}>
          {cores.length > 0 ? (
            <Campo id="cor-envios" rotulo="Cor das próximas imagens (opcional)">
              {(a) => (
                <select
                  {...a}
                  value={corDosEnvios}
                  onChange={(e) => setCorDosEnvios(e.target.value)}
                >
                  <option value="">Todas as cores</option>
                  {cores.map((cor) => (
                    <option key={cor.id} value={cor.id}>
                      {cor.nome}
                    </option>
                  ))}
                </select>
              )}
            </Campo>
          ) : null}
          <Campo
            id="novas-imagens"
            rotulo="Adicionar imagens"
            dica="JPEG, PNG ou WebP, até 15 MB cada. As versões para a loja são geradas em seguida."
          >
            {(a) => (
              <input
                {...a}
                type="file"
                accept={TIPOS_IMAGEM.join(',')}
                multiple
                onChange={escolherArquivos}
              />
            )}
          </Campo>
        </div>
      ) : null}

      {envios.length > 0 ? (
        <ul
          className="cartoes"
          aria-label="Envios em andamento"
          style={{ marginBottom: 'var(--espaco-4)' }}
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

      {processando ? (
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
        <p>Nenhuma imagem ainda.</p>
      ) : (
        <ul className="imagens">
          {imagens.map((imagem, indice) => (
            <li
              key={imagem.id}
              className="imagem-cartao"
              aria-busy={ocupada === imagem.id || undefined}
            >
              <Visualizacao imagem={imagem} nomeProduto={produto.nome} />
              <p style={{ margin: 0 }}>
                Posição {indice + 1} ·{' '}
                <span
                  className={imagem.status === 'falhou' ? 'etiqueta etiqueta-alerta' : 'etiqueta'}
                >
                  {ROTULO_STATUS_IMAGEM[imagem.status]}
                </span>
                {imagem.opcaoValorId
                  ? ` · ${cores.find((c) => c.id === imagem.opcaoValorId)?.nome ?? 'cor'}`
                  : null}
              </p>
              {imagem.status === 'falhou' ? (
                <p className="campo-erro">
                  Não foi possível processar. Substitua o arquivo ou exclua.
                </p>
              ) : null}
              {podeEditar ? (
                <>
                  <div className="linha">
                    <Botao
                      disabled={indice === 0 || ocupada !== null}
                      onClick={() => void mover(indice, -1)}
                      aria-label={`Mover imagem ${indice + 1} para antes`}
                    >
                      ↑ Antes
                    </Botao>
                    <Botao
                      disabled={indice === imagens.length - 1 || ocupada !== null}
                      onClick={() => void mover(indice, 1)}
                      aria-label={`Mover imagem ${indice + 1} para depois`}
                    >
                      ↓ Depois
                    </Botao>
                    <Botao
                      variante="perigo"
                      disabled={ocupada !== null}
                      onClick={() => void excluir(imagem)}
                      aria-label={`Excluir imagem ${indice + 1}`}
                    >
                      Excluir
                    </Botao>
                  </div>
                  <details>
                    <summary className="botao botao-discreto">Editar imagem {indice + 1}</summary>
                    <div className="pilha" style={{ marginTop: 'var(--espaco-3)' }}>
                      {cores.length > 0 ? (
                        <Campo id={`cor-${imagem.id}`} rotulo="Cor">
                          {(a) => (
                            <select
                              {...a}
                              value={imagem.opcaoValorId ?? ''}
                              disabled={ocupada !== null}
                              onChange={(e) =>
                                void atualizar(imagem, { opcaoValorId: e.target.value || null })
                              }
                            >
                              <option value="">Todas as cores</option>
                              {cores.map((cor) => (
                                <option key={cor.id} value={cor.id}>
                                  {cor.nome}
                                </option>
                              ))}
                            </select>
                          )}
                        </Campo>
                      ) : null}
                      <TextoAlternativo
                        imagem={imagem}
                        aoSalvar={(entrada) => atualizar(imagem, entrada)}
                      />
                      <Campo id={`substituir-${imagem.id}`} rotulo="Substituir arquivo">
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
                                void enviarArquivos(
                                  [arquivo],
                                  { substituirImagemId: imagem.id },
                                  imagem.opcaoValorId,
                                );
                              }
                            }}
                          />
                        )}
                      </Campo>
                    </div>
                  </details>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
