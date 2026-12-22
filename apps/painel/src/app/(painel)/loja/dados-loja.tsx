'use client';

import type { ContatoLoja } from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { type Resolver, useForm } from 'react-hook-form';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { type ClienteApi, clienteDaLoja, mensagemDeErro } from '../../../lib/api';
import {
  formularioContatoSchema,
  lerContatoLoja,
  salvarContatoLoja,
} from '../../../lib/contato-loja';
import { useSessao } from '../../../lib/sessao';
import { aplicarProblemasDaApi } from '../../../lib/validacao';

type Carga =
  | { tipo: 'carregando' }
  | { tipo: 'erro'; mensagem: string }
  | { tipo: 'pronta'; contato: ContatoLoja };

/** Tela Dados da loja (etapa 6, fatia 2b): dono e gerente (a API confere de novo). */
export function DadosLoja() {
  const { pode } = useSessao();
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Dados da loja</h1>
      </div>
      {pode('loja.editar') ? (
        <SecaoContato />
      ) : (
        <Aviso>Só o dono e o gerente alteram os dados da loja.</Aviso>
      )}
    </>
  );
}

function SecaoContato() {
  const { loja } = useSessao();
  const api = useMemo(() => clienteDaLoja(loja.id), [loja.id]);
  const [carga, setCarga] = useState<Carga>({ tipo: 'carregando' });

  const carregar = useCallback(
    () =>
      lerContatoLoja(api).then(
        (contato) => setCarga({ tipo: 'pronta', contato }),
        (falha: unknown) => setCarga({ tipo: 'erro', mensagem: mensagemDeErro(falha) }),
      ),
    [api],
  );
  useEffect(() => void carregar(), [carregar]);

  return (
    <section className="secao" aria-labelledby="titulo-contato">
      <h2 id="titulo-contato">Contato</h2>
      {carga.tipo === 'carregando' ? <Carregando /> : null}
      {carga.tipo === 'erro' ? (
        <Aviso tipo="erro">
          <p>Não foi possível carregar o contato: {carga.mensagem}</p>
          <Botao
            onClick={() => {
              setCarga({ tipo: 'carregando' });
              void carregar();
            }}
          >
            Tentar de novo
          </Botao>
        </Aviso>
      ) : null}
      {carga.tipo === 'pronta' ? (
        <FormularioContato
          api={api}
          salvo={carga.contato}
          aoSalvar={(contato) => setCarga({ tipo: 'pronta', contato })}
        />
      ) : null}
    </section>
  );
}

function FormularioContato({
  api,
  salvo,
  aoSalvar,
}: {
  api: ClienteApi;
  salvo: ContatoLoja;
  aoSalvar: (contato: ContatoLoja) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const formulario = useForm<{ email: string }, unknown, ContatoLoja>({
    // A entrada do schema é mais larga que o campo de texto.
    resolver: zodResolver(formularioContatoSchema) as Resolver<
      { email: string },
      unknown,
      ContatoLoja
    >,
    defaultValues: { email: salvo.email ?? '' },
  });
  const { errors: erros, isDirty, isSubmitting } = formulario.formState;

  async function salvar(corpo: ContatoLoja) {
    setErro(null);
    setSucesso(null);
    try {
      const atual = await salvarContatoLoja(api, corpo);
      aoSalvar(atual);
      formulario.reset({ email: atual.email ?? '' });
      setSucesso(atual.email ? `Contato salvo: ${atual.email}` : 'Contato removido.');
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      className="pilha"
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {sucesso && !isDirty ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
      {salvo.email === null ? (
        <Aviso tipo="alerta">
          Sem um e-mail de contato, o comprador não tem como responder aos e-mails do pedido.
        </Aviso>
      ) : null}
      <Campo
        id="contato-email"
        rotulo="E-mail de contato (opcional)"
        erro={erros.email?.message}
        dica="Aparece no site da loja e recebe as respostas dos e-mails do pedido. Fica público: prefira um endereço da loja."
      >
        {(a) => (
          <input
            {...a}
            type="email"
            inputMode="email"
            autoComplete="email"
            {...formulario.register('email')}
          />
        )}
      </Campo>
      <div className="linha">
        <Botao type="submit" variante="primario" ocupado={isSubmitting} disabled={!isDirty}>
          {isSubmitting ? 'Salvando…' : 'Salvar contato'}
        </Botao>
        {isDirty ? (
          <Botao variante="discreto" disabled={isSubmitting} onClick={() => formulario.reset()}>
            Descartar
          </Botao>
        ) : null}
      </div>
    </form>
  );
}
