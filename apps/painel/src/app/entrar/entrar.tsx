'use client';

import {
  type EntrarEntrada,
  entrarEntradaSchema,
  entrarRespostaSchema,
  type SessaoLojistaResposta,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Aviso, Carregando } from '../../componentes/aviso';
import { Botao } from '../../componentes/botao';
import { Campo } from '../../componentes/campo';
import { irParaFim, lerAcesso, lerFim } from '../../lib/acesso-assistido';
import { api, ErroApi, guardarLojaEscolhida, mensagemDeErro } from '../../lib/api';
import { guardarDestino, lerDestino, lojaDoLink } from '../../lib/destino';
import { AVISOS_DE_SENHA } from '../../lib/senha';
import { buscarSessao, sair } from '../../lib/sessao';
import { ROTULO_PAPEL, ROTULO_STATUS_LOJA } from '../../lib/textos';
import '../../lib/validacao';

type Etapa =
  | { tipo: 'verificando' }
  | { tipo: 'formulario' }
  | { tipo: 'escolher'; sessao: SessaoLojistaResposta };

export function Entrar() {
  const router = useRouter();
  const [etapa, setEtapa] = useState<Etapa>({ tipo: 'verificando' });
  const [erro, setErro] = useState<string | null>(null);
  const [avisoSenha, setAvisoSenha] = useState<string | null>(null);
  const tituloEscolha = useRef<HTMLHeadingElement>(null);

  const formulario = useForm<EntrarEntrada>({
    resolver: zodResolver(entrarEntradaSchema),
    defaultValues: { email: '', senha: '' },
  });
  const { errors, isSubmitting } = formulario.formState;

  /** Abre a loja na página de onde a pessoa veio, ou nos produtos. */
  function abrir(lojaId: string) {
    const destino = lerDestino();
    guardarDestino(null);
    guardarLojaEscolhida(lojaId);
    router.replace(destino);
  }

  function seguir(sessao: SessaoLojistaResposta) {
    const { lojas } = sessao;
    const loja = lojaDoLink(lerDestino(), lojas) ?? (lojas.length === 1 ? lojas[0] : undefined);
    if (loja) {
      abrir(loja.id);
      return;
    }
    setEtapa({ tipo: 'escolher', sessao });
  }

  // Já entrou? Vai direto para a escolha da loja.
  useEffect(() => {
    let ativo = true;
    // Com um acesso assistido na aba, o login do lojista não se aplica.
    if (lerAcesso()) {
      router.replace('/produtos');
      return;
    }
    const fim = lerFim();
    if (fim) {
      irParaFim(fim);
      return;
    }
    // Quem acabou de criar ou redefinir a senha sempre faz o login: se o "sair" falhou, a sessão
    // aqui pode ser de outra pessoa.
    const aviso = AVISOS_DE_SENHA.get(window.location.search);
    if (aviso) {
      setAvisoSenha(aviso);
      setEtapa({ tipo: 'formulario' });
      return;
    }
    buscarSessao(true)
      .then((sessao) => {
        if (ativo) seguir(sessao);
      })
      .catch(() => {
        if (ativo) setEtapa({ tipo: 'formulario' });
      });
    return () => {
      ativo = false;
    };
    // Só na montagem: `seguir` usa apenas o router e o sessionStorage.
  }, []);

  useEffect(() => {
    if (etapa.tipo === 'escolher') tituloEscolha.current?.focus();
  }, [etapa.tipo]);

  async function enviar(entrada: EntrarEntrada) {
    setErro(null);
    try {
      const resposta = await api.requisitar('/painel/auth/entrar', entrarRespostaSchema, {
        metodo: 'POST',
        corpo: entrada,
        semRedirecionar: true,
      });
      // O contrato prevê segundo fator, mas só para a equipe (Master): o lojista recebe sempre
      // "concluido". Outra etapa aqui é resposta inesperada.
      if (resposta.etapa !== 'concluido') {
        setErro('Etapa de verificação não suportada no painel do lojista.');
        return;
      }
      guardarLojaEscolhida(null);
      seguir(await buscarSessao(true));
    } catch (falha) {
      setErro(
        falha instanceof ErroApi && falha.status === 401
          ? 'E-mail ou senha incorretos.'
          : mensagemDeErro(falha),
      );
    }
  }

  if (etapa.tipo === 'verificando') return <Carregando />;

  if (etapa.tipo === 'escolher') {
    const { sessao } = etapa;
    return (
      <section aria-labelledby="titulo-escolha" className="pilha">
        <h2 id="titulo-escolha" ref={tituloEscolha} tabIndex={-1}>
          Olá, {sessao.usuario.nome}. Escolha a loja
        </h2>
        {sessao.lojas.length === 0 ? (
          <Aviso tipo="alerta">Seu usuário ainda não tem acesso a nenhuma loja.</Aviso>
        ) : (
          <ul className="cartoes">
            {sessao.lojas.map((loja) => (
              <li key={loja.id}>
                <Botao
                  className="largura-total"
                  style={{ width: '100%', justifyContent: 'space-between' }}
                  onClick={() => abrir(loja.id)}
                >
                  <span>{loja.nome}</span>
                  <span className="etiqueta">
                    {ROTULO_PAPEL[loja.papel]} · {ROTULO_STATUS_LOJA[loja.status]}
                  </span>
                </Botao>
              </li>
            ))}
          </ul>
        )}
        <Botao variante="discreto" onClick={() => void sair()}>
          Sair
        </Botao>
      </section>
    );
  }

  return (
    <form
      className="pilha"
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(enviar)(evento)}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {avisoSenha && !erro ? <Aviso tipo="sucesso">{avisoSenha}</Aviso> : null}
      <Campo id="email" rotulo="E-mail" erro={errors.email?.message}>
        {(atributos) => (
          <input
            {...atributos}
            type="email"
            autoComplete="username"
            inputMode="email"
            {...formulario.register('email')}
          />
        )}
      </Campo>
      <Campo id="senha" rotulo="Senha" erro={errors.senha?.message}>
        {(atributos) => (
          <input
            {...atributos}
            type="password"
            autoComplete="current-password"
            {...formulario.register('senha')}
          />
        )}
      </Campo>
      <Botao type="submit" variante="primario" ocupado={isSubmitting}>
        {isSubmitting ? 'Entrando…' : 'Entrar'}
      </Botao>
      <p>
        <Link href="/esqueci-senha">Esqueci a senha</Link>
      </p>
    </form>
  );
}
