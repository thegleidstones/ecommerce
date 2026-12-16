'use client';

import {
  type AtualizarProdutoEntrada,
  type CategoriaResposta,
  type PendenciaPublicacao,
  type ProdutoPainelResposta,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Aviso } from '../../../../componentes/aviso';
import { BarraSalvar } from '../../../../componentes/barra-salvar';
import { Botao } from '../../../../componentes/botao';
import { api, ErroApi, mensagemDeErro } from '../../../../lib/api';
import { ROTULO_PENDENCIA_PUBLICACAO } from '../../../../lib/textos';
import { aplicarProblemasDaApi } from '../../../../lib/validacao';
import {
  CamposBasicos,
  CamposCategorias,
  CamposFiscais,
  type EntradaFormularioProduto,
  schemaFormularioProduto,
  valoresDoProduto,
} from '../campos-produto';

export function ListaPendencias({ pendencias }: { pendencias: readonly PendenciaPublicacao[] }) {
  return (
    <ul>
      {pendencias.map((p) => (
        <li key={p}>{ROTULO_PENDENCIA_PUBLICACAO[p]}</li>
      ))}
    </ul>
  );
}

export function SecaoBasico({
  produto,
  podeEditar,
  categorias,
  aoSalvar,
}: {
  produto: ProdutoPainelResposta;
  podeEditar: boolean;
  categorias: readonly CategoriaResposta[];
  aoSalvar: (produto: ProdutoPainelResposta) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [recusa, setRecusa] = useState<PendenciaPublicacao[] | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const [acao, setAcao] = useState<'publicar' | 'rascunho' | 'arquivar' | null>(null);
  const avisoRecusa = useRef<HTMLDivElement>(null);
  const formulario = useForm<EntradaFormularioProduto, unknown, AtualizarProdutoEntrada>({
    resolver: zodResolver(schemaFormularioProduto),
    defaultValues: valoresDoProduto(produto),
  });
  const { isDirty, isSubmitting } = formulario.formState;

  function tratarFalha(falha: unknown) {
    if (falha instanceof ErroApi && falha.pendencias) {
      setRecusa(falha.pendencias);
      setErro(falha.message);
      // Leva o foco à lista de pendências para quem usa teclado ou leitor de tela.
      requestAnimationFrame(() => avisoRecusa.current?.focus());
      return;
    }
    if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
  }

  function depoisDeSalvar(atual: ProdutoPainelResposta, mensagem: string) {
    aoSalvar(atual);
    formulario.reset(valoresDoProduto(atual));
    setSucesso(mensagem);
  }

  async function salvar(entrada: AtualizarProdutoEntrada) {
    setErro(null);
    setRecusa(null);
    setSucesso(null);
    try {
      const atual = await api.requisitar(
        `/painel/produtos/${produto.id}`,
        produtoPainelRespostaSchema,
        {
          metodo: 'PATCH',
          corpo: entrada,
        },
      );
      depoisDeSalvar(atual, 'Dados salvos.');
    } catch (falha) {
      tratarFalha(falha);
    }
  }

  async function mudarStatus(tipo: 'publicar' | 'rascunho' | 'arquivar') {
    if (tipo === 'arquivar' && !window.confirm('Arquivar o produto? Ele sai da loja.')) return;
    setErro(null);
    setRecusa(null);
    setSucesso(null);
    setAcao(tipo);
    try {
      const atual =
        tipo === 'arquivar'
          ? await api.requisitar(
              `/painel/produtos/${produto.id}/arquivar`,
              produtoPainelRespostaSchema,
              {
                metodo: 'POST',
              },
            )
          : await api.requisitar(`/painel/produtos/${produto.id}`, produtoPainelRespostaSchema, {
              metodo: 'PATCH',
              corpo: { status: tipo === 'publicar' ? 'ativo' : 'rascunho' },
            });
      const mensagens = {
        publicar: 'Produto publicado.',
        rascunho: 'Produto voltou para rascunho.',
        arquivar: 'Produto arquivado.',
      };
      depoisDeSalvar(atual, mensagens[tipo]);
    } catch (falha) {
      tratarFalha(falha);
    } finally {
      setAcao(null);
    }
  }

  return (
    <form noValidate onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}>
      <section className="secao" id="secao-basico" aria-labelledby="titulo-basico">
        <h2 id="titulo-basico">Dados básicos</h2>
        {erro ? (
          <div ref={avisoRecusa} tabIndex={-1}>
            <Aviso tipo="erro" titulo={recusa ? 'Não foi possível publicar' : undefined}>
              <p>{erro}</p>
              {recusa ? <ListaPendencias pendencias={recusa} /> : null}
            </Aviso>
          </div>
        ) : null}
        {sucesso ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
        {produto.status !== 'ativo' && produto.pendenciasPublicacao.length > 0 && !recusa ? (
          <Aviso titulo="Para publicar falta:">
            <ListaPendencias pendencias={produto.pendenciasPublicacao} />
          </Aviso>
        ) : null}
        <fieldset disabled={!podeEditar} style={{ border: 0, padding: 0, margin: 0 }}>
          <CamposBasicos formulario={formulario} modo="edicao" />
        </fieldset>
        {podeEditar ? (
          <div className="linha" style={{ marginTop: 'var(--espaco-4)' }}>
            {produto.status !== 'ativo' ? (
              <Botao
                variante="primario"
                ocupado={acao === 'publicar'}
                disabled={isDirty || acao !== null}
                onClick={() => void mudarStatus('publicar')}
              >
                Publicar
              </Botao>
            ) : (
              <Botao
                ocupado={acao === 'rascunho'}
                disabled={isDirty || acao !== null}
                onClick={() => void mudarStatus('rascunho')}
              >
                Voltar para rascunho
              </Botao>
            )}
            {produto.status !== 'arquivado' ? (
              <Botao
                variante="perigo"
                ocupado={acao === 'arquivar'}
                disabled={isDirty || acao !== null}
                onClick={() => void mudarStatus('arquivar')}
              >
                Arquivar
              </Botao>
            ) : null}
            {isDirty ? <p className="dica">Salve as alterações antes de mudar o status.</p> : null}
          </div>
        ) : null}
      </section>

      <section className="secao" aria-labelledby="titulo-categorias">
        <h2 id="titulo-categorias">Categorias</h2>
        <fieldset disabled={!podeEditar} style={{ border: 0, padding: 0, margin: 0 }}>
          <CamposCategorias formulario={formulario} categorias={categorias} />
        </fieldset>
      </section>

      <section className="secao" aria-labelledby="titulo-fiscal">
        <h2 id="titulo-fiscal">Fiscal</h2>
        <fieldset disabled={!podeEditar} style={{ border: 0, padding: 0, margin: 0 }}>
          <CamposFiscais formulario={formulario} pendencias={produto.pendenciasFiscais} />
        </fieldset>
      </section>

      {podeEditar && (isDirty || isSubmitting) ? (
        <BarraSalvar situacao="Dados, categorias ou fiscal com alterações não salvas.">
          <Botao
            variante="discreto"
            disabled={isSubmitting}
            onClick={() => formulario.reset(valoresDoProduto(produto))}
          >
            Descartar
          </Botao>
          <Botao type="submit" variante="primario" ocupado={isSubmitting}>
            {isSubmitting ? 'Salvando…' : 'Salvar'}
          </Botao>
        </BarraSalvar>
      ) : null}
    </form>
  );
}
