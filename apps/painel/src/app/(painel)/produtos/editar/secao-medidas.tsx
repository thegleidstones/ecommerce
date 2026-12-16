'use client';

import {
  type AtualizarVariacaoEntrada,
  atualizarVariacaoEntradaSchema,
  type ProdutoPainelResposta,
  type VariacaoPainelResposta,
  variacaoPainelRespostaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Aviso } from '../../../../componentes/aviso';
import { Botao } from '../../../../componentes/botao';
import { Campo } from '../../../../componentes/campo';
import { ListaCartoes } from '../../../../componentes/lista-cartoes';
import { api, mensagemDeErro } from '../../../../lib/api';
import { formatarNumero, inteiroOuNulo } from '../../../../lib/formatos';
import { nomeDaVariacao } from '../../../../lib/textos';
import '../../../../lib/validacao';

type EntradaMedidas = z.input<typeof atualizarVariacaoEntradaSchema>;
const TODAS = 'todas';

function medidasDe(variacao: VariacaoPainelResposta | undefined): EntradaMedidas {
  return {
    pesoG: variacao?.pesoG ?? null,
    alturaMm: variacao?.alturaMm ?? null,
    larguraMm: variacao?.larguraMm ?? null,
    comprimentoMm: variacao?.comprimentoMm ?? null,
  };
}

function medida(valor: number | null, unidade: string): string {
  return valor === null ? 'falta' : `${formatarNumero(valor)} ${unidade}`;
}

/** Peso (g) e dimensões (mm) ficam na variação; a cotação de frete depende deles. */
export function SecaoMedidas({
  produto,
  podeEditar,
  aoSalvar,
}: {
  produto: ProdutoPainelResposta;
  podeEditar: boolean;
  aoSalvar: () => Promise<void>;
}) {
  const variacoes = produto.variacoes;
  const [alvo, setAlvo] = useState<string>(TODAS);
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<EntradaMedidas, unknown, AtualizarVariacaoEntrada>({
    resolver: zodResolver(atualizarVariacaoEntradaSchema),
    defaultValues: medidasDe(variacoes[0]),
  });
  const { errors, isSubmitting } = formulario.formState;

  function escolherAlvo(novo: string) {
    setAlvo(novo);
    formulario.reset(medidasDe(variacoes.find((v) => v.id === novo) ?? variacoes[0]));
  }

  async function salvar(entrada: AtualizarVariacaoEntrada) {
    setErro(null);
    const ids = alvo === TODAS ? variacoes.map((v) => v.id) : [alvo];
    const corpo = {
      pesoG: entrada.pesoG ?? null,
      alturaMm: entrada.alturaMm ?? null,
      larguraMm: entrada.larguraMm ?? null,
      comprimentoMm: entrada.comprimentoMm ?? null,
    };
    try {
      for (const id of ids) {
        await api.requisitar(`/painel/variacoes/${id}`, variacaoPainelRespostaSchema, {
          metodo: 'PATCH',
          corpo,
        });
      }
      await aoSalvar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
      await aoSalvar().catch(() => undefined);
    }
  }

  const campos = [
    ['pesoG', 'Peso (g)', 'Com embalagem, em gramas. Ex.: 350'],
    ['alturaMm', 'Altura (mm)', 'Em milímetros: 10 cm = 100 mm.'],
    ['larguraMm', 'Largura (mm)', 'Em milímetros.'],
    ['comprimentoMm', 'Comprimento (mm)', 'Em milímetros.'],
  ] as const;

  return (
    <section className="secao" id="secao-medidas" aria-labelledby="titulo-medidas">
      <h2 id="titulo-medidas">Peso e dimensões</h2>
      <p className="dica">Obrigatórios para publicar: o frete é calculado com eles.</p>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {podeEditar ? (
        <form
          noValidate
          onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
          className="pilha"
        >
          {variacoes.length > 1 ? (
            <Campo id="medidas-alvo" rotulo="Aplicar em">
              {(a) => (
                <select {...a} value={alvo} onChange={(e) => escolherAlvo(e.target.value)}>
                  <option value={TODAS}>Todas as variações ({variacoes.length})</option>
                  {variacoes.map((v) => (
                    <option key={v.id} value={v.id}>
                      Só {nomeDaVariacao(v.valores)}
                    </option>
                  ))}
                </select>
              )}
            </Campo>
          ) : null}
          <div className="grade-campos">
            {campos.map(([nome, rotulo, dica]) => (
              <Campo
                key={nome}
                id={`medida-${nome}`}
                rotulo={rotulo}
                dica={dica}
                erro={errors[nome]?.message}
              >
                {(a) => (
                  <input
                    {...a}
                    type="text"
                    inputMode="numeric"
                    {...formulario.register(nome, { setValueAs: inteiroOuNulo })}
                  />
                )}
              </Campo>
            ))}
          </div>
          <div>
            <Botao type="submit" ocupado={isSubmitting}>
              {isSubmitting ? 'Salvando…' : 'Salvar peso e dimensões'}
            </Botao>
          </div>
        </form>
      ) : null}
      {variacoes.length > 1 || !podeEditar ? (
        <ListaCartoes
          itens={variacoes}
          chave={(v) => v.id}
          legenda="Peso e dimensões por variação"
          colunas={[
            { titulo: 'Variação', celula: (v) => nomeDaVariacao(v.valores) },
            { titulo: 'Peso', celula: (v) => medida(v.pesoG, 'g') },
            { titulo: 'Altura', celula: (v) => medida(v.alturaMm, 'mm') },
            { titulo: 'Largura', celula: (v) => medida(v.larguraMm, 'mm') },
            { titulo: 'Comprimento', celula: (v) => medida(v.comprimentoMm, 'mm') },
          ]}
        />
      ) : null}
    </section>
  );
}
