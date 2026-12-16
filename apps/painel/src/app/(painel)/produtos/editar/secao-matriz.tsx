'use client';

import {
  type GerarMatrizEntrada,
  gerarMatrizEntradaSchema,
  MAXIMO_VARIACOES_POR_PRODUTO,
  type OpcaoResposta,
  type ProdutoPainelResposta,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useState } from 'react';
import { Controller, type FieldErrors, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Aviso } from '../../../../componentes/aviso';
import { Botao } from '../../../../componentes/botao';
import { Campo } from '../../../../componentes/campo';
import { EntradaDinheiro } from '../../../../componentes/entrada-dinheiro';
import { api, mensagemDeErro } from '../../../../lib/api';
import { formatarNumero, inteiroOuNulo } from '../../../../lib/formatos';
import '../../../../lib/validacao';

type EntradaMatriz = z.input<typeof gerarMatrizEntradaSchema>;
type Selecao = EntradaMatriz['opcoes'];

/** Primeira mensagem de erro em qualquer nível (os `refine` do contrato ficam na raiz). */
export function primeiraMensagem(erros: FieldErrors | undefined): string | undefined {
  if (!erros) return undefined;
  for (const valor of Object.values(erros as Record<string, unknown>)) {
    if (!valor || typeof valor !== 'object') continue;
    const { message } = valor as { message?: unknown };
    if (typeof message === 'string' && message) return message;
    const interna = primeiraMensagem(valor);
    if (interna) return interna;
  }
  return undefined;
}

function selecaoInicial(produto: ProdutoPainelResposta): Selecao {
  const porOpcao = new Map<string, Set<string>>();
  for (const variacao of produto.variacoes) {
    for (const valor of variacao.valores) {
      porOpcao.set(valor.opcaoId, (porOpcao.get(valor.opcaoId) ?? new Set()).add(valor.valorId));
    }
  }
  return [...porOpcao].map(([opcaoId, valores]) => ({ opcaoId, valorIds: [...valores] }));
}

function alternar(selecao: Selecao, opcaoId: string, valorId: string, marcar: boolean): Selecao {
  const atual = selecao.find((s) => s.opcaoId === opcaoId)?.valorIds ?? [];
  const valores = marcar ? [...new Set([...atual, valorId])] : atual.filter((v) => v !== valorId);
  const resto = selecao.filter((s) => s.opcaoId !== opcaoId);
  return valores.length > 0 ? [...resto, { opcaoId, valorIds: valores }] : resto;
}

export function SecaoMatriz({
  produto,
  podeEditar,
  opcoes,
  aoGerar,
}: {
  produto: ProdutoPainelResposta;
  podeEditar: boolean;
  opcoes: readonly OpcaoResposta[];
  aoGerar: (produto: ProdutoPainelResposta) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const formulario = useForm<EntradaMatriz, unknown, GerarMatrizEntrada>({
    resolver: zodResolver(gerarMatrizEntradaSchema),
    defaultValues: { opcoes: selecaoInicial(produto), padrao: { precoCentavos: 0 } },
  });
  const { errors, isSubmitting } = formulario.formState;
  const selecao = formulario.watch('opcoes');
  const combinacoes =
    selecao.length === 0 ? 0 : selecao.reduce((total, s) => total * s.valorIds.length, 1);

  async function gerar(entrada: GerarMatrizEntrada) {
    setErro(null);
    setSucesso(null);
    try {
      const atual = await api.requisitar(
        `/painel/produtos/${produto.id}/variacoes/matriz`,
        produtoPainelRespostaSchema,
        { metodo: 'POST', corpo: entrada },
      );
      // Conta pelos ids: a variação "Única" pode sair quando a matriz é gerada.
      const existentes = new Set(produto.variacoes.map((v) => v.id));
      const novas = atual.variacoes.filter((v) => !existentes.has(v.id)).length;
      aoGerar(atual);
      setSucesso(
        novas > 0
          ? `${formatarNumero(novas)} ${novas === 1 ? 'variação criada' : 'variações criadas'}.`
          : 'Nenhuma combinação nova: as existentes ficaram como estavam.',
      );
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    }
  }

  const resumoErro = primeiraMensagem(errors);
  return (
    <section className="secao" id="secao-matriz" aria-labelledby="titulo-matriz">
      <h2 id="titulo-matriz">Opções e combinações</h2>
      {opcoes.length === 0 ? (
        <p>
          Cadastre as opções da loja (como Tamanho e Cor) em <Link href="/opcoes">Opções</Link>.
        </p>
      ) : (
        <form
          noValidate
          onSubmit={(evento) => void formulario.handleSubmit(gerar)(evento)}
          className="pilha"
        >
          <p className="dica">
            Marque os valores e gere as combinações que faltam. As existentes ficam como estão; para
            tirar uma combinação da loja, desative a variação. Sem opções, o produto tem a variação
            “Única”.
          </p>
          {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
          {sucesso ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
          <fieldset
            disabled={!podeEditar}
            className="pilha"
            style={{ border: 0, padding: 0, margin: 0 }}
          >
            <Controller
              control={formulario.control}
              name="opcoes"
              render={({ field }) => (
                <>
                  {opcoes.map((opcao) => {
                    const marcados = new Set(
                      field.value.find((s) => s.opcaoId === opcao.id)?.valorIds ?? [],
                    );
                    return (
                      <fieldset key={opcao.id} className="grupo">
                        <legend>{opcao.nome}</legend>
                        {opcao.valores.length === 0 ? (
                          <p className="dica">Sem valores cadastrados.</p>
                        ) : (
                          <div className="opcoes-em-linha">
                            {[...opcao.valores]
                              .sort((a, b) => a.ordem - b.ordem)
                              .map((valor) => (
                                <label key={valor.id} className="caixa">
                                  <input
                                    type="checkbox"
                                    checked={marcados.has(valor.id)}
                                    onChange={(e) =>
                                      field.onChange(
                                        alternar(field.value, opcao.id, valor.id, e.target.checked),
                                      )
                                    }
                                  />
                                  {valor.corHex ? (
                                    <span
                                      className="amostra-cor"
                                      style={{ background: valor.corHex }}
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {valor.valor}
                                </label>
                              ))}
                          </div>
                        )}
                      </fieldset>
                    );
                  })}
                </>
              )}
            />
            <fieldset className="grupo">
              <legend>Valores iniciais das novas variações</legend>
              <div className="grade-campos">
                <Controller
                  control={formulario.control}
                  name="padrao.precoCentavos"
                  render={({ field, fieldState }) => (
                    <Campo id="matriz-preco" rotulo="Preço (R$)" erro={fieldState.error?.message}>
                      {(a) => (
                        <EntradaDinheiro
                          {...a}
                          name={field.name}
                          onBlur={field.onBlur}
                          valor={field.value}
                          aoMudar={(c) => field.onChange(c ?? undefined)}
                        />
                      )}
                    </Campo>
                  )}
                />
                <Campo id="matriz-peso" rotulo="Peso (g)" erro={errors.padrao?.pesoG?.message}>
                  {(a) => (
                    <input
                      {...a}
                      type="text"
                      inputMode="numeric"
                      {...formulario.register('padrao.pesoG', { setValueAs: inteiroOuNulo })}
                    />
                  )}
                </Campo>
                <Campo
                  id="matriz-altura"
                  rotulo="Altura (mm)"
                  erro={errors.padrao?.alturaMm?.message}
                >
                  {(a) => (
                    <input
                      {...a}
                      type="text"
                      inputMode="numeric"
                      {...formulario.register('padrao.alturaMm', { setValueAs: inteiroOuNulo })}
                    />
                  )}
                </Campo>
                <Campo
                  id="matriz-largura"
                  rotulo="Largura (mm)"
                  erro={errors.padrao?.larguraMm?.message}
                >
                  {(a) => (
                    <input
                      {...a}
                      type="text"
                      inputMode="numeric"
                      {...formulario.register('padrao.larguraMm', { setValueAs: inteiroOuNulo })}
                    />
                  )}
                </Campo>
                <Campo
                  id="matriz-comprimento"
                  rotulo="Comprimento (mm)"
                  erro={errors.padrao?.comprimentoMm?.message}
                >
                  {(a) => (
                    <input
                      {...a}
                      type="text"
                      inputMode="numeric"
                      {...formulario.register('padrao.comprimentoMm', {
                        setValueAs: inteiroOuNulo,
                      })}
                    />
                  )}
                </Campo>
              </div>
            </fieldset>
          </fieldset>
          <p aria-live="polite">
            {combinacoes > 0
              ? `${formatarNumero(combinacoes)} combinações no total (máximo ${MAXIMO_VARIACOES_POR_PRODUTO}).`
              : 'Nenhum valor marcado.'}
          </p>
          {resumoErro ? (
            <p className="campo-erro" role="alert">
              {resumoErro}
            </p>
          ) : null}
          {podeEditar ? (
            <div>
              <Botao type="submit" ocupado={isSubmitting} disabled={combinacoes === 0}>
                {isSubmitting ? 'Gerando…' : 'Gerar combinações'}
              </Botao>
            </div>
          ) : null}
        </form>
      )}
    </section>
  );
}
