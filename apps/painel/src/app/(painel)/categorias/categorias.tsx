'use client';

import {
  type AtualizarCategoriaEntrada,
  atualizarCategoriaEntradaSchema,
  type CategoriaResposta,
  categoriaRespostaSchema,
  type CriarCategoriaEntrada,
  criarCategoriaEntradaSchema,
  listaCategoriasRespostaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { api, mensagemDeErro } from '../../../lib/api';
import { categoriasEmArvore, comDescendentes } from '../../../lib/categorias';
import { inteiroOuIndefinido, textoOuIndefinido, textoOuNulo } from '../../../lib/formatos';
import type { ErrosDe, Registrar } from '../../../lib/formulario';
import { useSessao } from '../../../lib/sessao';
import { aplicarProblemasDaApi } from '../../../lib/validacao';

type CampoCategoria = 'nome' | 'slug' | 'categoriaPaiId' | 'ordem';

/** Campos comuns a criar e editar (os nomes são os mesmos nos dois schemas do contrato). */
function CamposCategoria({
  prefixo,
  register,
  erros,
  categorias,
  excluir,
}: {
  prefixo: string;
  register: Registrar<CampoCategoria>;
  erros: ErrosDe<CampoCategoria>;
  categorias: readonly CategoriaResposta[];
  excluir: Set<string>;
}) {
  return (
    <div className="grade-campos">
      <Campo id={`${prefixo}-nome`} rotulo="Nome" erro={erros.nome?.message}>
        {(a) => <input {...a} type="text" maxLength={80} {...register('nome')} />}
      </Campo>
      <Campo id={`${prefixo}-pai`} rotulo="Dentro de" erro={erros.categoriaPaiId?.message}>
        {(a) => (
          <select {...a} {...register('categoriaPaiId', { setValueAs: textoOuNulo })}>
            <option value="">Nenhuma (categoria principal)</option>
            {categoriasEmArvore(categorias)
              .filter(({ categoria }) => !excluir.has(categoria.id))
              .map(({ categoria, nivel }) => (
                <option key={categoria.id} value={categoria.id}>
                  {'— '.repeat(nivel)}
                  {categoria.nome}
                </option>
              ))}
          </select>
        )}
      </Campo>
      <Campo
        id={`${prefixo}-slug`}
        rotulo="Endereço (slug)"
        dica="Deixe vazio para gerar a partir do nome."
        erro={erros.slug?.message}
      >
        {(a) => (
          <input
            {...a}
            type="text"
            maxLength={120}
            autoCapitalize="none"
            spellCheck={false}
            {...register('slug', { setValueAs: textoOuIndefinido })}
          />
        )}
      </Campo>
      <Campo
        id={`${prefixo}-ordem`}
        rotulo="Ordem"
        dica="Menor aparece primeiro."
        erro={erros.ordem?.message}
      >
        {(a) => (
          <input
            {...a}
            type="text"
            inputMode="numeric"
            {...register('ordem', { setValueAs: inteiroOuIndefinido })}
          />
        )}
      </Campo>
    </div>
  );
}

function NovaCategoria({
  categorias,
  aoCriar,
}: {
  categorias: readonly CategoriaResposta[];
  aoCriar: (categoria: CategoriaResposta) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<
    z.input<typeof criarCategoriaEntradaSchema>,
    unknown,
    CriarCategoriaEntrada
  >({
    resolver: zodResolver(criarCategoriaEntradaSchema),
    defaultValues: { nome: '', categoriaPaiId: null, ordem: 0 },
  });
  const { errors, isSubmitting } = formulario.formState;

  async function criar(entrada: CriarCategoriaEntrada) {
    setErro(null);
    try {
      const categoria = await api.requisitar('/painel/categorias', categoriaRespostaSchema, {
        metodo: 'POST',
        corpo: entrada,
      });
      formulario.reset({ nome: '', categoriaPaiId: entrada.categoriaPaiId ?? null, ordem: 0 });
      aoCriar(categoria);
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <section className="secao" aria-labelledby="titulo-nova-categoria">
      <h2 id="titulo-nova-categoria">Nova categoria</h2>
      <form
        noValidate
        onSubmit={(evento) => void formulario.handleSubmit(criar)(evento)}
        className="pilha"
      >
        {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
        <CamposCategoria
          prefixo="nova"
          register={(nome, opcoes) => formulario.register(nome, opcoes)}
          erros={errors}
          categorias={categorias}
          excluir={new Set()}
        />
        <div>
          <Botao type="submit" variante="primario" ocupado={isSubmitting}>
            {isSubmitting ? 'Criando…' : 'Criar categoria'}
          </Botao>
        </div>
      </form>
    </section>
  );
}

function EditarCategoria({
  categoria,
  categorias,
  aoTerminar,
}: {
  categoria: CategoriaResposta;
  categorias: readonly CategoriaResposta[];
  aoTerminar: (alterada: CategoriaResposta | null) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<
    z.input<typeof atualizarCategoriaEntradaSchema>,
    unknown,
    AtualizarCategoriaEntrada
  >({
    resolver: zodResolver(atualizarCategoriaEntradaSchema),
    defaultValues: {
      nome: categoria.nome,
      slug: categoria.slug,
      categoriaPaiId: categoria.categoriaPaiId,
      ordem: categoria.ordem,
    },
  });
  const { errors, isSubmitting } = formulario.formState;

  async function salvar(entrada: AtualizarCategoriaEntrada) {
    setErro(null);
    try {
      aoTerminar(
        await api.requisitar(`/painel/categorias/${categoria.id}`, categoriaRespostaSchema, {
          metodo: 'PATCH',
          corpo: entrada,
        }),
      );
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
      className="pilha"
      style={{ marginTop: 'var(--espaco-3)' }}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <CamposCategoria
        prefixo={`editar-${categoria.id}`}
        register={(nome, opcoes) => formulario.register(nome, opcoes)}
        erros={errors}
        categorias={categorias}
        excluir={comDescendentes(categorias, categoria.id)}
      />
      <div className="linha">
        <Botao type="submit" variante="primario" ocupado={isSubmitting}>
          Salvar
        </Botao>
        <Botao variante="discreto" onClick={() => aoTerminar(null)}>
          Cancelar
        </Botao>
      </div>
    </form>
  );
}

export function Categorias() {
  const { pode } = useSessao();
  const podeEditar = pode('catalogo.editar');
  const [categorias, setCategorias] = useState<CategoriaResposta[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const [editando, setEditando] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    try {
      const lista = await api.requisitar('/painel/categorias', listaCategoriasRespostaSchema);
      setCategorias(lista.itens);
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function excluir(categoria: CategoriaResposta) {
    if (!window.confirm(`Excluir a categoria “${categoria.nome}”?`)) return;
    setErro(null);
    setSucesso(null);
    try {
      await api.executar(`/painel/categorias/${categoria.id}`, { metodo: 'DELETE' });
      setSucesso(`Categoria “${categoria.nome}” excluída.`);
      await carregar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    }
  }

  const nomes = new Map((categorias ?? []).map((c) => [c.id, c.nome]));
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Categorias</h1>
      </div>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {sucesso ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
      {categorias === null ? (
        <Carregando />
      ) : (
        <>
          {podeEditar ? (
            <NovaCategoria
              categorias={categorias}
              aoCriar={(nova) => {
                setSucesso(`Categoria “${nova.nome}” criada.`);
                void carregar();
              }}
            />
          ) : null}
          <section className="secao" aria-labelledby="titulo-arvore">
            <h2 id="titulo-arvore">Categorias da loja</h2>
            {categorias.length === 0 ? (
              <p>Nenhuma categoria ainda.</p>
            ) : (
              <ul className="arvore">
                {categoriasEmArvore(categorias).map(({ categoria, nivel }) => (
                  <li
                    key={categoria.id}
                    className="cartao"
                    style={{
                      marginLeft: `calc(${nivel} * var(--espaco-5))`,
                      marginBottom: 'var(--espaco-2)',
                    }}
                  >
                    <div
                      className="linha"
                      style={{ justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <div>
                        <strong>{categoria.nome}</strong>{' '}
                        <small>
                          /{categoria.slug} · ordem {categoria.ordem}
                          {categoria.categoriaPaiId
                            ? ` · dentro de ${nomes.get(categoria.categoriaPaiId) ?? '?'}`
                            : ''}
                        </small>
                      </div>
                      {podeEditar && editando !== categoria.id ? (
                        <div className="linha">
                          <Botao
                            onClick={() => setEditando(categoria.id)}
                            aria-label={`Editar ${categoria.nome}`}
                          >
                            Editar
                          </Botao>
                          <Botao
                            variante="perigo"
                            onClick={() => void excluir(categoria)}
                            aria-label={`Excluir ${categoria.nome}`}
                          >
                            Excluir
                          </Botao>
                        </div>
                      ) : null}
                    </div>
                    {editando === categoria.id ? (
                      <EditarCategoria
                        categoria={categoria}
                        categorias={categorias}
                        aoTerminar={(alterada) => {
                          setEditando(null);
                          if (alterada) {
                            setSucesso(`Categoria “${alterada.nome}” salva.`);
                            void carregar();
                          }
                        }}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}
