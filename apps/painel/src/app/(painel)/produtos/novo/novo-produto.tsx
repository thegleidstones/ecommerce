'use client';

import {
  type AtualizarProdutoEntrada,
  type CategoriaResposta,
  criarProdutoEntradaSchema,
  listaCategoriasRespostaSchema,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Aviso } from '../../../../componentes/aviso';
import { BarraSalvar } from '../../../../componentes/barra-salvar';
import { Botao, classesBotao } from '../../../../componentes/botao';
import { api, mensagemDeErro } from '../../../../lib/api';
import { useSessao } from '../../../../lib/sessao';
import { aplicarProblemasDaApi } from '../../../../lib/validacao';
import {
  CamposBasicos,
  CamposCategorias,
  CamposFiscais,
  type EntradaFormularioProduto,
  schemaFormularioProduto,
  VALORES_INICIAIS_PRODUTO,
} from '../campos-produto';

export function NovoProduto() {
  const router = useRouter();
  const { pode } = useSessao();
  const [categorias, setCategorias] = useState<CategoriaResposta[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<EntradaFormularioProduto, unknown, AtualizarProdutoEntrada>({
    resolver: zodResolver(schemaFormularioProduto),
    defaultValues: VALORES_INICIAIS_PRODUTO,
  });

  useEffect(() => {
    api
      .requisitar('/painel/categorias', listaCategoriasRespostaSchema)
      .then((dados) => setCategorias(dados.itens))
      .catch((falha: unknown) => setErro(mensagemDeErro(falha)));
  }, []);

  if (!pode('catalogo.editar')) {
    return <Aviso tipo="alerta">Seu papel nesta loja não permite cadastrar produtos.</Aviso>;
  }

  async function salvar(saida: AtualizarProdutoEntrada) {
    setErro(null);
    // Criado em rascunho, com a variação "Única"; opções, preços e imagens vêm na edição.
    const entrada = criarProdutoEntradaSchema.safeParse({ ...saida, status: 'rascunho' });
    if (!entrada.success) {
      setErro(entrada.error.issues[0]?.message ?? 'Dados inválidos.');
      return;
    }
    try {
      const produto = await api.requisitar('/painel/produtos', produtoPainelRespostaSchema, {
        metodo: 'POST',
        corpo: entrada.data,
      });
      router.replace(`/produtos/editar?id=${produto.id}`);
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  const { isSubmitting } = formulario.formState;
  return (
    <form noValidate onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}>
      <div className="cabecalho-pagina">
        <h1>Novo produto</h1>
      </div>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <section className="secao" aria-labelledby="titulo-basico">
        <h2 id="titulo-basico">Dados básicos</h2>
        <CamposBasicos formulario={formulario} modo="novo" />
      </section>
      <section className="secao" aria-labelledby="titulo-categorias">
        <h2 id="titulo-categorias">Categorias</h2>
        <CamposCategorias formulario={formulario} categorias={categorias} />
      </section>
      <section className="secao" aria-labelledby="titulo-fiscal">
        <h2 id="titulo-fiscal">Fiscal</h2>
        <CamposFiscais formulario={formulario} />
      </section>
      <p className="dica">
        O produto começa como rascunho. Depois de criar, você adiciona tamanhos e cores, preços,
        estoque, peso, dimensões e imagens.
      </p>
      <BarraSalvar>
        <Link href="/produtos" className={classesBotao('discreto')}>
          Cancelar
        </Link>
        <Botao type="submit" variante="primario" ocupado={isSubmitting}>
          {isSubmitting ? 'Criando…' : 'Criar produto'}
        </Botao>
      </BarraSalvar>
    </form>
  );
}
