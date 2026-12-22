'use client';

import {
  type CadastroTotpResposta,
  type EntrarEntrada,
  entrarEntradaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao, Campo, Carregando } from '@ecommerce/ui/painel';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { CodigosRecuperacao } from '../../componentes/codigos-recuperacao';
import { TituloEtapa } from '../../componentes/titulo-etapa';
import { api } from '../../lib/api';
import {
  agruparSegredo,
  AVISOS_DE_SENHA,
  confirmarCadastro,
  depoisDoErro,
  enviarSegundoFator,
  enviarSenha,
  type EtapaTela,
  type ModoCodigo,
} from '../../lib/entrada';
import { buscarSessao, useEsquecerAoSair, useRecarregarAoRestaurar } from '../../lib/sessao';
import { FormularioCodigo } from './formulario-codigo';
import '../../lib/validacao';

/** Entrada da equipe: senha, segundo fator (ou o cadastro dele) e códigos de recuperação. */
export function Entrar() {
  const router = useRouter();
  const [etapa, setEtapa] = useState<EtapaTela>({ tipo: 'verificando' });
  const [erro, setErro] = useState<string | null>(null);
  const [avisoSenha, setAvisoSenha] = useState<string | null>(null);
  useRecarregarAoRestaurar();
  // O segredo e os códigos não ficam na cópia que o "voltar" restaura.
  useEsquecerAoSair(() => setEtapa({ tipo: 'verificando' }));

  // Já entrou? Vai direto para as lojas.
  useEffect(() => {
    let ativo = true;
    // Quem acabou de definir a senha sempre faz o login: se o "sair" falhou, a sessão aqui pode ser
    // de outra pessoa.
    const aviso = AVISOS_DE_SENHA.get(window.location.search);
    if (aviso) {
      setAvisoSenha(aviso);
      setEtapa({ tipo: 'senha' });
      return;
    }
    buscarSessao(true)
      .then(() => {
        if (ativo) setEtapa({ tipo: 'concluida' });
      })
      .catch(() => {
        if (ativo) setEtapa({ tipo: 'senha' });
      });
    return () => {
      ativo = false;
    };
  }, []);

  useEffect(() => {
    if (etapa.tipo === 'concluida') router.replace('/lojas');
  }, [etapa.tipo, router]);

  async function tentar(acao: () => Promise<EtapaTela>) {
    setErro(null);
    try {
      setEtapa(await acao());
    } catch (falha) {
      const depois = depoisDoErro(etapa, falha);
      setErro(depois.mensagem);
      setEtapa(depois.etapa);
    }
  }

  const recomecar = () => {
    setErro(null);
    setEtapa({ tipo: 'senha' });
  };

  if (etapa.tipo === 'verificando') return <Carregando />;
  if (etapa.tipo === 'concluida') return <Carregando texto="Abrindo as lojas…" />;
  if (etapa.tipo === 'codigos') {
    return (
      <CodigosRecuperacao
        codigos={etapa.codigos}
        rotuloSeguir="Ir para as lojas"
        aoSeguir={() => setEtapa({ tipo: 'concluida' })}
      />
    );
  }

  return (
    <>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {avisoSenha && !erro && etapa.tipo === 'senha' ? (
        <Aviso tipo="sucesso">{avisoSenha}</Aviso>
      ) : null}
      {etapa.tipo === 'senha' ? (
        <FormularioSenha aoEnviar={(entrada) => tentar(() => enviarSenha(api, entrada))} />
      ) : null}
      {etapa.tipo === 'segundo_fator' ? (
        <SegundoFator
          aoEnviar={(codigo) => tentar(() => enviarSegundoFator(api, codigo))}
          aoRecomecar={recomecar}
        />
      ) : null}
      {etapa.tipo === 'cadastro' ? (
        <CadastroSegundoFator
          dados={etapa.dados}
          aoEnviar={(codigo) => tentar(() => confirmarCadastro(api, codigo))}
          aoRecomecar={recomecar}
        />
      ) : null}
    </>
  );
}

function FormularioSenha({ aoEnviar }: { aoEnviar: (entrada: EntrarEntrada) => Promise<void> }) {
  const { register, handleSubmit, formState } = useForm<EntrarEntrada>({
    resolver: zodResolver(entrarEntradaSchema),
    defaultValues: { email: '', senha: '' },
  });
  const { errors, isSubmitting } = formState;
  return (
    <form className="pilha" noValidate onSubmit={(evento) => void handleSubmit(aoEnviar)(evento)}>
      <Campo id="email" rotulo="E-mail" erro={errors.email?.message}>
        {(atributos) => (
          <input
            {...atributos}
            type="email"
            autoComplete="username"
            inputMode="email"
            {...register('email')}
          />
        )}
      </Campo>
      <Campo id="senha" rotulo="Senha" erro={errors.senha?.message}>
        {(atributos) => (
          <input
            {...atributos}
            type="password"
            autoComplete="current-password"
            {...register('senha')}
          />
        )}
      </Campo>
      <Botao type="submit" variante="primario" ocupado={isSubmitting}>
        {isSubmitting ? 'Entrando…' : 'Entrar'}
      </Botao>
    </form>
  );
}

function SegundoFator({
  aoEnviar,
  aoRecomecar,
}: {
  aoEnviar: (codigo: string) => Promise<void>;
  aoRecomecar: () => void;
}) {
  const [modo, setModo] = useState<ModoCodigo>('aplicativo');
  return (
    <section className="pilha">
      <TituloEtapa>Confirme que é você</TituloEtapa>
      <FormularioCodigo key={modo} modo={modo} rotuloBotao="Confirmar" aoEnviar={aoEnviar} />
      <Botao onClick={() => setModo(modo === 'aplicativo' ? 'recuperacao' : 'aplicativo')}>
        {modo === 'aplicativo' ? 'Usar um código de recuperação' : 'Usar o código do aplicativo'}
      </Botao>
      <Botao variante="discreto" onClick={aoRecomecar}>
        Entrar com outro e-mail
      </Botao>
    </section>
  );
}

function CadastroSegundoFator({
  dados,
  aoEnviar,
  aoRecomecar,
}: {
  dados: CadastroTotpResposta;
  aoEnviar: (codigo: string) => Promise<void>;
  aoRecomecar: () => void;
}) {
  return (
    <section className="pilha">
      <TituloEtapa>Cadastre o segundo fator</TituloEtapa>
      <p>
        Leia o QR com um aplicativo autenticador no celular e digite o código que ele mostrar. Você
        vai usar o aplicativo em toda entrada.
      </p>
      {/* Desenhado no navegador: o segredo não vai a nenhum serviço externo. */}
      <div className="qr">
        <QRCodeSVG
          value={dados.uriOtpauth}
          size={224}
          level="M"
          marginSize={4}
          title="QR do segundo fator"
        />
      </div>
      <p>
        Sem câmera? Digite esta chave no aplicativo:{' '}
        <strong className="segredo">{agruparSegredo(dados.segredo)}</strong>
      </p>
      <FormularioCodigo modo="aplicativo" rotuloBotao="Cadastrar" aoEnviar={aoEnviar} />
      <Botao variante="discreto" onClick={aoRecomecar}>
        Entrar com outro e-mail
      </Botao>
    </section>
  );
}
