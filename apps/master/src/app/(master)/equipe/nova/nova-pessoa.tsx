'use client';

import {
  criarPessoaEntradaSchema,
  papelEquipeSchema,
  type PessoaComLinkResposta,
  pessoaComLinkRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao, Campo, classesBotao } from '@ecommerce/ui/painel';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { LinkGerado } from '../../../../componentes/link-gerado';
import { api, mensagemDeErro } from '../../../../lib/api';
import { DICA_CODIGO, FORMULARIO_CODIGO, problemaDoCodigo } from '../../../../lib/entrada';
import { emailRepetido } from '../../../../lib/equipe';
import { useEsquecerAoSair } from '../../../../lib/sessao';
import { ROTULO_PAPEL } from '../../../../lib/textos';
import { aplicarProblemasDaApi, z } from '../../../../lib/validacao';

/** O do contrato, com o código aceitando "123 456" e o papel ainda não escolhido. */
const formularioSchema = criarPessoaEntradaSchema.extend({
  papel: z.enum(papelEquipeSchema.options, { error: 'Escolha o papel.' }),
  codigo: FORMULARIO_CODIGO.aplicativo.shape.codigo,
});
type Entrada = z.output<typeof formularioSchema>;

export function NovaPessoa() {
  // O link fica só aqui: some ao sair da tela.
  const [criada, setCriada] = useState<PessoaComLinkResposta | null>(null);
  useEsquecerAoSair(() => setCriada(null));

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Adicionar pessoa</h1>
        <Link href="/equipe">Voltar à equipe</Link>
      </div>
      {criada ? (
        <>
          <Aviso tipo="sucesso">
            {criada.pessoa.nome} entrou na equipe. Falta definir a senha pelo link e cadastrar o
            aplicativo autenticador no primeiro acesso.
          </Aviso>
          <LinkGerado link={criada.link} nome={criada.pessoa.nome} />
          <div className="linha">
            <Link
              href={`/equipe/detalhe?id=${criada.pessoa.id}`}
              className={classesBotao('secundario')}
            >
              Abrir a ficha
            </Link>
            <Botao onClick={() => setCriada(null)}>Adicionar outra</Botao>
          </div>
        </>
      ) : (
        <Formulario aoCriar={setCriada} />
      )}
    </>
  );
}

function Formulario({ aoCriar }: { aoCriar: (resposta: PessoaComLinkResposta) => void }) {
  const [erro, setErro] = useState<string | null>(null);
  const { register, handleSubmit, setError, formState } = useForm<
    z.input<typeof formularioSchema>,
    unknown,
    Entrada
  >({
    resolver: zodResolver(formularioSchema),
    defaultValues: { nome: '', email: '', codigo: '' },
  });
  const { errors, isSubmitting } = formState;

  async function enviar(entrada: Entrada) {
    setErro(null);
    try {
      aoCriar(
        await api.requisitar('/master/equipe', pessoaComLinkRespostaSchema, {
          metodo: 'POST',
          corpo: entrada,
        }),
      );
    } catch (falha) {
      const recusado = problemaDoCodigo(falha);
      if (recusado) {
        setError('codigo', { type: 'api', message: recusado }, { shouldFocus: true });
      } else if (emailRepetido(falha)) {
        setError('email', { type: 'api', message: mensagemDeErro(falha) }, { shouldFocus: true });
      } else if (!aplicarProblemasDaApi(falha, setError)) {
        setErro(mensagemDeErro(falha));
      }
    }
  }

  return (
    <form noValidate onSubmit={(evento) => void handleSubmit(enviar)(evento)}>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <section className="secao" aria-labelledby="titulo-pessoa">
        <h2 id="titulo-pessoa">Pessoa</h2>
        <div className="grade-campos">
          <Campo id="nome" rotulo="Nome" erro={errors.nome?.message}>
            {(atributos) => (
              <input {...atributos} type="text" autoComplete="off" {...register('nome')} />
            )}
          </Campo>
          <Campo
            id="email"
            rotulo="E-mail"
            dica="É o login da pessoa. Nenhum e-mail é enviado: você entrega o link."
            erro={errors.email?.message}
          >
            {(atributos) => (
              <input
                {...atributos}
                type="email"
                inputMode="email"
                autoComplete="off"
                {...register('email')}
              />
            )}
          </Campo>
          <Campo id="papel" rotulo="Papel" erro={errors.papel?.message}>
            {(atributos) => (
              <select {...atributos} {...register('papel')}>
                <option value="">Escolha…</option>
                {papelEquipeSchema.options.map((papel) => (
                  <option key={papel} value={papel}>
                    {ROTULO_PAPEL[papel]}
                  </option>
                ))}
              </select>
            )}
          </Campo>
          <Campo
            id="codigo"
            rotulo="Código do seu aplicativo"
            dica={DICA_CODIGO}
            erro={errors.codigo?.message}
          >
            {(atributos) => (
              <input
                {...atributos}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                {...register('codigo')}
              />
            )}
          </Campo>
        </div>
      </section>
      <Botao type="submit" variante="primario" ocupado={isSubmitting}>
        {isSubmitting ? 'Adicionando…' : 'Adicionar e gerar o link'}
      </Botao>
    </form>
  );
}
