'use client';

import {
  atualizarVariacaoEntradaSchema,
  type EdicaoMassaVariacoesEntrada,
  edicaoMassaVariacoesEntradaSchema,
  type ProdutoPainelResposta,
  variacaoPainelRespostaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { Aviso } from '../../../../componentes/aviso';
import { Botao } from '../../../../componentes/botao';
import { Campo } from '../../../../componentes/campo';
import { EntradaDinheiro } from '../../../../componentes/entrada-dinheiro';
import { api, ErroApi, mensagemDeErro } from '../../../../lib/api';
import { formatarNumero, inteiroOuIndefinido } from '../../../../lib/formatos';
import { nomeDaVariacao } from '../../../../lib/textos';
import '../../../../lib/validacao';
import { ListaPendencias } from './secao-basico';

type ItemMassa = z.input<typeof edicaoMassaVariacoesEntradaSchema>['itens'][number];
/** Linha da grade: os campos da edição em massa e o "ativa" (que vai por PATCH da variação). */
type LinhaGrade = ItemMassa & { ativa: boolean };
interface EntradaGrade {
  itens: LinhaGrade[];
}

/**
 * Schema da grade montado com os do contrato: cada linha é um item da edição em massa mais o
 * `ativa` do schema de atualização da variação.
 */
const schemaGrade = z.object({
  itens: z.array(
    edicaoMassaVariacoesEntradaSchema.shape.itens.element.and(
      z.object({ ativa: atualizarVariacaoEntradaSchema.shape.ativa.unwrap() }),
    ),
  ),
});

export function SecaoVariacoes({
  produto,
  podeEditar,
  podeAjustarEstoque,
  aoSalvar,
}: {
  produto: ProdutoPainelResposta;
  podeEditar: boolean;
  podeAjustarEstoque: boolean;
  aoSalvar: () => Promise<void>;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [pendencias, setPendencias] = useState<ErroApi['pendencias']>(undefined);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const variacoes = produto.variacoes;
  const formulario = useForm<EntradaGrade, unknown, z.output<typeof schemaGrade>>({
    resolver: zodResolver(schemaGrade),
    defaultValues: {
      itens: variacoes.map((v) => ({
        variacaoId: v.id,
        precoCentavos: v.precoCentavos,
        precoPromocionalCentavos: v.precoPromocionalCentavos,
        disponivel: podeAjustarEstoque ? v.estoque.disponivel : undefined,
        ativa: v.ativa,
      })),
    },
  });
  const { errors, isDirty, isSubmitting } = formulario.formState;

  async function salvar({ itens }: z.output<typeof schemaGrade>) {
    setErro(null);
    setPendencias(undefined);
    setSucesso(null);
    const originais = new Map(variacoes.map((v) => [v.id, v]));
    const massa: EdicaoMassaVariacoesEntrada['itens'] = [];
    const ativacoes: { id: string; ativa: boolean }[] = [];
    for (const item of itens) {
      const original = originais.get(item.variacaoId);
      if (!original) continue;
      if (item.ativa !== original.ativa) ativacoes.push({ id: item.variacaoId, ativa: item.ativa });
      const mudou = {
        ...(item.precoCentavos !== undefined &&
          item.precoCentavos !== original.precoCentavos && { precoCentavos: item.precoCentavos }),
        ...(item.precoPromocionalCentavos !== undefined &&
          item.precoPromocionalCentavos !== original.precoPromocionalCentavos && {
            precoPromocionalCentavos: item.precoPromocionalCentavos,
          }),
        ...(podeAjustarEstoque &&
          item.disponivel !== undefined &&
          item.disponivel !== original.estoque.disponivel && { disponivel: item.disponivel }),
      };
      if (Object.keys(mudou).length > 0) {
        // O contrato confere o promocional contra o preço: manda os dois quando um muda.
        massa.push({
          variacaoId: item.variacaoId,
          ...mudou,
          ...('precoPromocionalCentavos' in mudou || 'precoCentavos' in mudou
            ? {
                precoCentavos: item.precoCentavos,
                precoPromocionalCentavos: item.precoPromocionalCentavos ?? null,
              }
            : {}),
        });
      }
    }
    if (massa.length === 0 && ativacoes.length === 0) {
      setSucesso('Nada mudou.');
      return;
    }
    try {
      for (const { id, ativa } of ativacoes) {
        await api.requisitar(`/painel/variacoes/${id}`, variacaoPainelRespostaSchema, {
          metodo: 'PATCH',
          corpo: atualizarVariacaoEntradaSchema.parse({ ativa }),
        });
      }
      if (massa.length > 0) {
        await api.requisitar(
          '/painel/produtos/variacoes/massa',
          z.array(variacaoPainelRespostaSchema),
          {
            metodo: 'PATCH',
            corpo: edicaoMassaVariacoesEntradaSchema.parse({ itens: massa }),
          },
        );
      }
      await aoSalvar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
      if (falha instanceof ErroApi) setPendencias(falha.pendencias);
      // Parte pode ter sido gravada: relê para a grade mostrar o estado real.
      await aoSalvar().catch(() => undefined);
    }
  }

  return (
    <section className="secao" id="secao-variacoes" aria-labelledby="titulo-variacoes">
      <h2 id="titulo-variacoes">Variações, preços e estoque</h2>
      {erro ? (
        <Aviso tipo="erro">
          <p>{erro}</p>
          {pendencias ? <ListaPendencias pendencias={pendencias} /> : null}
        </Aviso>
      ) : null}
      {sucesso ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
      {!podeAjustarEstoque ? (
        <p className="dica">
          Seu papel não permite ajustar o estoque: o saldo aparece só para consulta.
        </p>
      ) : null}
      <form noValidate onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}>
        <fieldset disabled={!podeEditar} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="grade-variacoes">
            <div className="grade-variacoes-cabecalho" aria-hidden="true">
              <span>Variação</span>
              <span>Preço (R$)</span>
              <span>Promocional (R$)</span>
              <span>Saldo disponível</span>
              <span>Ativa</span>
              <span>Reservado</span>
            </div>
            {variacoes.map((variacao, indice) => {
              const errosLinha = errors.itens?.[indice];
              const nome = nomeDaVariacao(variacao.valores);
              return (
                <fieldset key={variacao.id} className="variacao-linha">
                  <legend className="so-leitor">{nome}</legend>
                  <div className="variacao-nome" aria-hidden="true">
                    <strong>{nome}</strong>
                    <br />
                    <small>SKU {variacao.sku}</small>
                  </div>
                  <Controller
                    control={formulario.control}
                    name={`itens.${indice}.precoCentavos`}
                    render={({ field, fieldState }) => (
                      <Campo
                        id={`preco-${variacao.id}`}
                        rotulo={`Preço de ${nome} (R$)`}
                        erro={fieldState.error?.message}
                      >
                        {(a) => (
                          <EntradaDinheiro
                            {...a}
                            name={field.name}
                            onBlur={field.onBlur}
                            valor={field.value}
                            aoMudar={(c) => field.onChange(c ?? Number.NaN)}
                          />
                        )}
                      </Campo>
                    )}
                  />
                  <Controller
                    control={formulario.control}
                    name={`itens.${indice}.precoPromocionalCentavos`}
                    render={({ field, fieldState }) => (
                      <Campo
                        id={`promo-${variacao.id}`}
                        rotulo={`Preço promocional de ${nome} (R$)`}
                        erro={fieldState.error?.message}
                      >
                        {(a) => (
                          <EntradaDinheiro
                            {...a}
                            name={field.name}
                            onBlur={field.onBlur}
                            placeholder="sem promoção"
                            valor={field.value}
                            aoMudar={field.onChange}
                          />
                        )}
                      </Campo>
                    )}
                  />
                  {podeAjustarEstoque ? (
                    <Campo
                      id={`saldo-${variacao.id}`}
                      rotulo={`Saldo de ${nome}`}
                      erro={errosLinha?.disponivel?.message}
                    >
                      {(a) => (
                        <input
                          {...a}
                          type="text"
                          inputMode="numeric"
                          {...formulario.register(`itens.${indice}.disponivel`, {
                            setValueAs: inteiroOuIndefinido,
                          })}
                        />
                      )}
                    </Campo>
                  ) : (
                    <p>
                      <span className="so-leitor">Saldo: </span>
                      {formatarNumero(variacao.estoque.disponivel)}
                    </p>
                  )}
                  <label className="caixa">
                    <input type="checkbox" {...formulario.register(`itens.${indice}.ativa`)} />
                    <span className="rotulo-celular">Ativa</span>
                    <span className="so-leitor"> ({nome})</span>
                  </label>
                  <p className="dica" style={{ margin: 0 }}>
                    {formatarNumero(variacao.estoque.reservado)} reservado
                  </p>
                </fieldset>
              );
            })}
          </div>
        </fieldset>
        {podeEditar ? (
          <div className="linha" style={{ marginTop: 'var(--espaco-4)' }}>
            <Botao
              type="submit"
              variante={isDirty ? 'primario' : 'secundario'}
              ocupado={isSubmitting}
            >
              {isSubmitting ? 'Salvando…' : 'Salvar variações'}
            </Botao>
            {isDirty ? (
              <Botao variante="discreto" onClick={() => formulario.reset()}>
                Descartar
              </Botao>
            ) : null}
          </div>
        ) : null}
      </form>
    </section>
  );
}
