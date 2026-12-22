'use client';

import {
  type CadastrarLojaEntrada,
  cadastrarLojaEntradaSchema,
  type LojaCadastradaResposta,
  lojaCadastradaRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao, Campo, classesBotao } from '@ecommerce/ui/painel';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { api, mensagemDeErro } from '../../../../lib/api';
import { campoDoConflito, textoConvite } from '../../../../lib/lojas';
import { useSessao } from '../../../../lib/sessao';
import { aplicarProblemasDaApi } from '../../../../lib/validacao';

export function NovaLoja() {
  const { pode } = useSessao();
  const [cadastrada, setCadastrada] = useState<LojaCadastradaResposta | null>(null);

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Cadastrar loja</h1>
        <Link href="/lojas">Voltar às lojas</Link>
      </div>
      {!pode('lojas.cadastrar') ? (
        <Aviso tipo="alerta">Seu papel não permite cadastrar lojas.</Aviso>
      ) : cadastrada ? (
        <Resultado loja={cadastrada} aoCadastrarOutra={() => setCadastrada(null)} />
      ) : (
        <Formulario aoCadastrar={setCadastrada} />
      )}
    </>
  );
}

function Resultado({
  loja,
  aoCadastrarOutra,
}: {
  loja: LojaCadastradaResposta;
  aoCadastrarOutra: () => void;
}) {
  const caixa = useRef<HTMLDivElement>(null);
  useEffect(() => caixa.current?.focus(), []);
  return (
    <>
      <div ref={caixa} tabIndex={-1}>
        <Aviso tipo="sucesso" titulo={`${loja.nome} cadastrada como pendente.`}>
          <p>{textoConvite(loja.convite)}</p>
        </Aviso>
      </div>
      <div className="linha">
        <Link href={`/lojas/detalhe?id=${loja.id}`} className={classesBotao('primario')}>
          Abrir a loja
        </Link>
        <Botao onClick={aoCadastrarOutra}>Cadastrar outra</Botao>
      </div>
    </>
  );
}

function Formulario({ aoCadastrar }: { aoCadastrar: (loja: LojaCadastradaResposta) => void }) {
  const [erro, setErro] = useState<string | null>(null);
  const { register, handleSubmit, setError, formState } = useForm<CadastrarLojaEntrada>({
    resolver: zodResolver(cadastrarLojaEntradaSchema),
    defaultValues: { nome: '', subdominio: '', documento: '', dono: { nome: '', email: '' } },
  });
  const { errors, isSubmitting } = formState;

  async function enviar(entrada: CadastrarLojaEntrada) {
    setErro(null);
    try {
      aoCadastrar(
        await api.requisitar('/master/lojas', lojaCadastradaRespostaSchema, {
          metodo: 'POST',
          corpo: entrada,
        }),
      );
    } catch (falha) {
      const campo = campoDoConflito(falha);
      if (campo) {
        setError(campo, { type: 'api', message: mensagemDeErro(falha) }, { shouldFocus: true });
      } else if (!aplicarProblemasDaApi(falha, setError)) {
        setErro(mensagemDeErro(falha));
      }
    }
  }

  return (
    <form noValidate onSubmit={(evento) => void handleSubmit(enviar)(evento)}>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <section className="secao" aria-labelledby="titulo-loja">
        <h2 id="titulo-loja">Loja</h2>
        <div className="grade-campos">
          <Campo id="nome" rotulo="Nome" erro={errors.nome?.message}>
            {(atributos) => (
              <input {...atributos} type="text" autoComplete="off" {...register('nome')} />
            )}
          </Campo>
          <Campo
            id="subdominio"
            rotulo="Subdomínio"
            dica="Endereço da loja: letras minúsculas, números e hífen."
            erro={errors.subdominio?.message}
          >
            {(atributos) => (
              <input
                {...atributos}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                {...register('subdominio')}
              />
            )}
          </Campo>
          <Campo id="documento" rotulo="CPF ou CNPJ" erro={errors.documento?.message}>
            {(atributos) => (
              <input
                {...atributos}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                {...register('documento')}
              />
            )}
          </Campo>
        </div>
      </section>
      <section className="secao" aria-labelledby="titulo-dono">
        <h2 id="titulo-dono">Dono</h2>
        <div className="grade-campos">
          <Campo id="dono-nome" rotulo="Nome do dono" erro={errors.dono?.nome?.message}>
            {(atributos) => (
              <input {...atributos} type="text" autoComplete="off" {...register('dono.nome')} />
            )}
          </Campo>
          <Campo
            id="dono-email"
            rotulo="E-mail do dono"
            dica="Se ele ainda não tem login, o convite para definir a senha vai para este e-mail."
            erro={errors.dono?.email?.message}
          >
            {(atributos) => (
              <input
                {...atributos}
                type="email"
                inputMode="email"
                autoComplete="off"
                {...register('dono.email')}
              />
            )}
          </Campo>
        </div>
      </section>
      <Botao type="submit" variante="primario" ocupado={isSubmitting}>
        {isSubmitting ? 'Cadastrando…' : 'Cadastrar loja'}
      </Botao>
    </form>
  );
}
