'use client';

import { type FreteLoja, type FreteLojaResposta, UFS } from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { EntradaDinheiro } from '../../../componentes/entrada-dinheiro';
import { type ClienteApi, mensagemDeErro } from '../../../lib/api';
import {
  type EntradaDadosEnvio,
  formularioDadosEnvioSchema,
  salvarDadosEnvio,
  valoresDoFormulario,
} from '../../../lib/frete';
import { aplicarProblemasDaApi } from '../../../lib/validacao';

/** Carga dos dados de envio, feita pela tela (o cartão do Melhor Envio também os usa). */
export type CargaDadosEnvio =
  | { tipo: 'carregando' }
  | { tipo: 'erro'; mensagem: string }
  | { tipo: 'pronta'; dados: FreteLojaResposta };

/**
 * Seção "Dados de envio" (etapa 5, fatia 8b; decisão 0009): remetente das etiquetas e origem da
 * cotação, e o frete de contingência. Falha ao carregar fica só aqui, sem formulário vazio por
 * cima de dados salvos.
 */
export function DadosEnvio({
  api,
  carga,
  aoTentarDeNovo,
  aoSalvar,
}: {
  api: ClienteApi;
  carga: CargaDadosEnvio;
  aoTentarDeNovo: () => void;
  aoSalvar: (dados: FreteLojaResposta) => void;
}) {
  return (
    <section className="secao" aria-labelledby="titulo-dados-envio">
      <h2 id="titulo-dados-envio">Dados de envio</h2>
      <p className="dica">
        De onde saem os pacotes: o endereço é a origem do cálculo do frete e o remetente das
        etiquetas. Também o prazo para postar e o frete cobrado se o provedor não responder.
      </p>
      {carga.tipo === 'carregando' ? <Carregando /> : null}
      {carga.tipo === 'erro' ? (
        <Aviso tipo="erro">
          <p>Não foi possível carregar os dados de envio: {carga.mensagem}</p>
          <Botao onClick={aoTentarDeNovo}>Tentar de novo</Botao>
        </Aviso>
      ) : null}
      {carga.tipo === 'pronta' ? (
        <FormularioDadosEnvio api={api} salvos={carga.dados} aoSalvar={aoSalvar} />
      ) : null}
    </section>
  );
}

function FormularioDadosEnvio({
  api,
  salvos,
  aoSalvar,
}: {
  api: ClienteApi;
  salvos: FreteLojaResposta;
  aoSalvar: (dados: FreteLojaResposta) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const formulario = useForm<EntradaDadosEnvio, unknown, FreteLoja>({
    // A entrada do schema é mais larga que os valores (a união pela caixa da contingência).
    resolver: zodResolver(formularioDadosEnvioSchema) as Resolver<
      EntradaDadosEnvio,
      unknown,
      FreteLoja
    >,
    defaultValues: valoresDoFormulario(salvos),
  });
  const { register, control, watch, formState } = formulario;
  const { errors: erros, isDirty, isSubmitting } = formState;
  const remetente = erros.remetente;
  const endereco = remetente?.endereco;
  const usarContingencia = watch('usarContingencia');

  async function salvar(corpo: FreteLoja) {
    setErro(null);
    setSucesso(null);
    try {
      const atual = await salvarDadosEnvio(api, corpo);
      aoSalvar(atual);
      formulario.reset(valoresDoFormulario(atual));
      setSucesso('Dados de envio salvos.');
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  const texto = (
    id: string,
    rotulo: string,
    nome: Parameters<typeof register>[0],
    mensagem: string | undefined,
    extras: { autoComplete?: string; inputMode?: 'numeric' | 'tel' | 'email'; dica?: string } = {},
  ) => (
    <Campo id={id} rotulo={rotulo} erro={mensagem} dica={extras.dica}>
      {(a) => (
        <input
          {...a}
          type={extras.inputMode === 'email' ? 'email' : 'text'}
          inputMode={extras.inputMode}
          autoComplete={extras.autoComplete ?? 'off'}
          {...register(nome)}
        />
      )}
    </Campo>
  );

  return (
    <form
      noValidate
      className="pilha"
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {sucesso && !isDirty ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
      {salvos.remetente === null ? (
        <Aviso tipo="alerta">
          Preencha os dados de envio: sem eles, o Melhor Envio não pode ser ativado.
        </Aviso>
      ) : null}

      <fieldset className="grupo">
        <legend>Remetente</legend>
        <div className="grade-campos">
          {texto('envio-nome', 'Nome ou razão social', 'remetente.nome', remetente?.nome?.message, {
            autoComplete: 'organization',
          })}
          {texto(
            'envio-documento',
            'CPF ou CNPJ',
            'remetente.documento',
            remetente?.documento?.message,
            {
              inputMode: 'numeric',
            },
          )}
          {texto(
            'envio-telefone',
            'Telefone com DDD',
            'remetente.telefone',
            remetente?.telefone?.message,
            {
              inputMode: 'tel',
              autoComplete: 'tel',
            },
          )}
          {texto('envio-email', 'E-mail', 'remetente.email', remetente?.email?.message, {
            inputMode: 'email',
            autoComplete: 'email',
          })}
          {texto(
            'envio-ie',
            'Inscrição estadual (opcional)',
            'remetente.inscricaoEstadual',
            remetente?.inscricaoEstadual?.message,
            { dica: 'Como está no cadastro da empresa, ou ISENTO.' },
          )}
        </div>
      </fieldset>

      <fieldset className="grupo">
        <legend>Endereço de coleta</legend>
        <div className="grade-campos">
          {texto('envio-cep', 'CEP', 'remetente.endereco.cep', endereco?.cep?.message, {
            inputMode: 'numeric',
            autoComplete: 'postal-code',
          })}
          {texto(
            'envio-logradouro',
            'Rua ou avenida',
            'remetente.endereco.logradouro',
            endereco?.logradouro?.message,
            { autoComplete: 'address-line1' },
          )}
          {texto('envio-numero', 'Número', 'remetente.endereco.numero', endereco?.numero?.message)}
          {texto(
            'envio-complemento',
            'Complemento (opcional)',
            'remetente.endereco.complemento',
            endereco?.complemento?.message,
            { autoComplete: 'address-line2' },
          )}
          {texto('envio-bairro', 'Bairro', 'remetente.endereco.bairro', endereco?.bairro?.message)}
          {texto('envio-cidade', 'Cidade', 'remetente.endereco.cidade', endereco?.cidade?.message, {
            autoComplete: 'address-level2',
          })}
          <Campo id="envio-uf" rotulo="Estado" erro={endereco?.uf?.message}>
            {(a) => (
              <select {...a} autoComplete="address-level1" {...register('remetente.endereco.uf')}>
                <option value="">Escolha</option>
                {UFS.map((uf) => (
                  <option key={uf} value={uf}>
                    {uf}
                  </option>
                ))}
              </select>
            )}
          </Campo>
        </div>
      </fieldset>

      <fieldset className="grupo">
        <legend>Prazo de postagem</legend>
        <Campo
          id="envio-postagem"
          rotulo="Dias para postar"
          erro={erros.postagemDias?.message}
          dica="Dias úteis entre a compra e a entrega do pacote à transportadora. Somados ao prazo de toda opção de frete mostrada ao cliente."
        >
          {(a) => (
            <input
              {...a}
              type="number"
              inputMode="numeric"
              min={0}
              max={30}
              step={1}
              {...register('postagemDias', { valueAsNumber: true })}
            />
          )}
        </Campo>
      </fieldset>

      <fieldset className="grupo">
        <legend>Frete de contingência</legend>
        <label className="caixa">
          <input type="checkbox" {...register('usarContingencia')} />
          Cobrar um frete fixo quando o provedor de frete não responder
        </label>
        <p className="dica">
          {usarContingencia
            ? 'Se o provedor ficar fora do ar, o checkout oferece este valor e prazo.'
            : 'Sem contingência, se o provedor ficar fora do ar, o checkout pede ao cliente para tentar de novo em instantes.'}
        </p>
        {usarContingencia ? (
          <div className="grade-campos">
            <Controller
              control={control}
              name="contingencia.valorCentavos"
              render={({ field }) => (
                <Campo
                  id="envio-contingencia-valor"
                  rotulo="Valor (R$)"
                  erro={erros.contingencia?.valorCentavos?.message}
                >
                  {(a) => (
                    <EntradaDinheiro
                      {...a}
                      name={field.name}
                      onBlur={field.onBlur}
                      valor={field.value}
                      aoMudar={field.onChange}
                    />
                  )}
                </Campo>
              )}
            />
            <Campo
              id="envio-contingencia-prazo"
              rotulo="Prazo (dias úteis)"
              erro={erros.contingencia?.prazoDias?.message}
            >
              {(a) => (
                <input
                  {...a}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={90}
                  step={1}
                  {...register('contingencia.prazoDias', {
                    setValueAs: (valor: unknown) =>
                      valor === '' || valor === null ? null : Number(valor),
                  })}
                />
              )}
            </Campo>
          </div>
        ) : null}
      </fieldset>

      <div className="linha">
        <Botao type="submit" variante="primario" ocupado={isSubmitting} disabled={!isDirty}>
          {isSubmitting ? 'Salvando…' : 'Salvar dados de envio'}
        </Botao>
        {isDirty ? (
          <Botao
            variante="discreto"
            disabled={isSubmitting}
            onClick={() => formulario.reset(valoresDoFormulario(salvos))}
          >
            Descartar
          </Botao>
        ) : null}
      </div>
    </form>
  );
}
