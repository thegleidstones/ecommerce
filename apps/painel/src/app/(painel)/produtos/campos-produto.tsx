'use client';

import {
  type AtualizarProdutoEntrada,
  atualizarProdutoEntradaSchema,
  type CategoriaResposta,
  gerarSlug,
  origemMercadoriaSchema,
  type PendenciaFiscal,
  type ProdutoPainelResposta,
  unidadeComercialSchema,
} from '@ecommerce/contratos';
import { Controller, type UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';
import { Aviso } from '../../../componentes/aviso';
import { Campo } from '../../../componentes/campo';
import { categoriasEmArvore } from '../../../lib/categorias';
import { textoOuIndefinido, textoOuNulo } from '../../../lib/formatos';
import { listarComE, ROTULO_ORIGEM, ROTULO_PENDENCIA_FISCAL } from '../../../lib/textos';
import '../../../lib/validacao';

/** O formulário do produto usa o schema de atualização do contrato (novo e edição). */
export const schemaFormularioProduto = atualizarProdutoEntradaSchema;
export type EntradaFormularioProduto = z.input<typeof atualizarProdutoEntradaSchema>;
export type FormularioProduto = UseFormReturn<
  EntradaFormularioProduto,
  unknown,
  AtualizarProdutoEntrada
>;

export const VALORES_INICIAIS_PRODUTO: EntradaFormularioProduto = {
  nome: '',
  descricao: null,
  marca: null,
  categoriaIds: [],
  ncm: null,
  cest: null,
  origem: null,
  unidade: 'UN',
  cfopPadrao: null,
  cstCsosn: null,
};

export function valoresDoProduto(produto: ProdutoPainelResposta): EntradaFormularioProduto {
  return {
    nome: produto.nome,
    slug: produto.slug,
    descricao: produto.descricao,
    marca: produto.marca,
    // Arquivado não é editável aqui (rota própria): o campo fica vazio e não é enviado.
    status: produto.status === 'arquivado' ? undefined : produto.status,
    categoriaIds: produto.categoriaIds,
    ncm: produto.ncm,
    cest: produto.cest,
    origem: produto.origem,
    unidade: produto.unidade,
    cfopPadrao: produto.cfopPadrao,
    cstCsosn: produto.cstCsosn,
  };
}

export function CamposBasicos({
  formulario,
  modo,
}: {
  formulario: FormularioProduto;
  modo: 'novo' | 'edicao';
}) {
  const { register, formState, watch } = formulario;
  const erros = formState.errors;
  const nome = watch('nome') ?? '';
  return (
    <div className="grade-campos">
      <Campo id="nome" rotulo="Nome" erro={erros.nome?.message} className="largura-total">
        {(a) => <input {...a} type="text" maxLength={150} {...register('nome')} />}
      </Campo>
      {modo === 'edicao' ? (
        <Campo
          id="slug"
          rotulo="Endereço (slug)"
          erro={erros.slug?.message}
          dica="Mudar o endereço mantém o antigo redirecionando para o novo."
          className="largura-total"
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
      ) : (
        <p className="dica largura-total">
          Endereço na loja: <code>/{gerarSlug(nome) || '…'}</code> (dá para mudar depois).
        </p>
      )}
      <Campo
        id="descricao"
        rotulo="Descrição"
        erro={erros.descricao?.message}
        className="largura-total"
      >
        {(a) => (
          <textarea
            {...a}
            maxLength={10_000}
            {...register('descricao', { setValueAs: textoOuNulo })}
          />
        )}
      </Campo>
      <Campo id="marca" rotulo="Marca (opcional)" erro={erros.marca?.message}>
        {(a) => (
          <input
            {...a}
            type="text"
            maxLength={80}
            {...register('marca', { setValueAs: textoOuNulo })}
          />
        )}
      </Campo>
      {modo === 'edicao' ? (
        <Campo
          id="status"
          rotulo="Status"
          erro={erros.status?.message}
          dica="Publicado aparece na loja. Para publicar, as variações ativas precisam de preço, peso e dimensões."
        >
          {(a) => (
            <select {...a} {...register('status', { setValueAs: textoOuIndefinido })}>
              {watch('status') === undefined ? <option value="">Arquivado</option> : null}
              <option value="rascunho">Rascunho</option>
              <option value="ativo">Publicado</option>
            </select>
          )}
        </Campo>
      ) : null}
    </div>
  );
}

export function CamposCategorias({
  formulario,
  categorias,
}: {
  formulario: FormularioProduto;
  categorias: readonly CategoriaResposta[];
}) {
  const arvore = categoriasEmArvore(categorias);
  const erro = formulario.formState.errors.categoriaIds?.message;
  if (categorias.length === 0) {
    return <p>Nenhuma categoria cadastrada. Crie em Categorias.</p>;
  }
  return (
    <Controller
      control={formulario.control}
      name="categoriaIds"
      render={({ field }) => {
        const marcadas = new Set(field.value ?? []);
        return (
          <fieldset
            className="grupo"
            aria-describedby={erro ? 'categorias-erro' : undefined}
            aria-invalid={erro ? true : undefined}
          >
            <legend>Categorias do produto</legend>
            {arvore.map(({ categoria, nivel }) => (
              <label
                key={categoria.id}
                className="caixa"
                style={{ paddingLeft: `calc(${nivel} * var(--espaco-5))` }}
              >
                <input
                  type="checkbox"
                  checked={marcadas.has(categoria.id)}
                  onBlur={field.onBlur}
                  onChange={(evento) => {
                    const novas = new Set(marcadas);
                    if (evento.target.checked) novas.add(categoria.id);
                    else novas.delete(categoria.id);
                    field.onChange([...novas]);
                  }}
                />
                {categoria.nome}
              </label>
            ))}
            {erro ? (
              <p id="categorias-erro" className="campo-erro">
                {erro}
              </p>
            ) : null}
          </fieldset>
        );
      }}
    />
  );
}

export function CamposFiscais({
  formulario,
  pendencias,
}: {
  formulario: FormularioProduto;
  pendencias?: readonly PendenciaFiscal[];
}) {
  const { register, formState } = formulario;
  const erros = formState.errors;
  return (
    <>
      {pendencias && pendencias.length > 0 ? (
        <Aviso tipo="alerta" titulo="Dados fiscais incompletos">
          <p>
            Falta {listarComE(pendencias.map((p) => ROTULO_PENDENCIA_FISCAL[p]))}. O produto pode
            ser vendido, mas a nota fiscal só é emitida com esses dados. Confirme os códigos com o
            seu contador.
          </p>
        </Aviso>
      ) : null}
      <div className="grade-campos">
        <Campo id="ncm" rotulo="NCM" erro={erros.ncm?.message} dica="8 dígitos. Ex.: 6109.10.00">
          {(a) => (
            <input
              {...a}
              type="text"
              inputMode="numeric"
              maxLength={12}
              {...register('ncm', { setValueAs: textoOuNulo })}
            />
          )}
        </Campo>
        <Campo
          id="cest"
          rotulo="CEST (opcional)"
          erro={erros.cest?.message}
          dica="7 dígitos, só com substituição tributária."
        >
          {(a) => (
            <input
              {...a}
              type="text"
              inputMode="numeric"
              maxLength={10}
              {...register('cest', { setValueAs: textoOuNulo })}
            />
          )}
        </Campo>
        <Campo id="origem" rotulo="Origem da mercadoria" erro={erros.origem?.message}>
          {(a) => (
            <select {...a} {...register('origem', { setValueAs: textoOuNulo })}>
              <option value="">Não informada</option>
              {origemMercadoriaSchema.options.map((origem) => (
                <option key={origem} value={origem}>
                  {ROTULO_ORIGEM[origem]}
                </option>
              ))}
            </select>
          )}
        </Campo>
        <Campo id="unidade" rotulo="Unidade comercial" erro={erros.unidade?.message}>
          {(a) => (
            <select {...a} {...register('unidade')}>
              {unidadeComercialSchema.options.map((unidade) => (
                <option key={unidade} value={unidade}>
                  {unidade}
                </option>
              ))}
            </select>
          )}
        </Campo>
        <Campo
          id="cfopPadrao"
          rotulo="CFOP padrão"
          erro={erros.cfopPadrao?.message}
          dica="4 dígitos. A operação pode trocar."
        >
          {(a) => (
            <input
              {...a}
              type="text"
              inputMode="numeric"
              maxLength={6}
              {...register('cfopPadrao', { setValueAs: textoOuNulo })}
            />
          )}
        </Campo>
        <Campo
          id="cstCsosn"
          rotulo="CST ou CSOSN"
          erro={erros.cstCsosn?.message}
          dica="CST (2 dígitos) no regime normal ou CSOSN (3 dígitos) no Simples."
        >
          {(a) => (
            <input
              {...a}
              type="text"
              inputMode="numeric"
              maxLength={3}
              {...register('cstCsosn', { setValueAs: textoOuNulo })}
            />
          )}
        </Campo>
      </div>
    </>
  );
}
