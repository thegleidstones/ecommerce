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
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useForm } from 'react-hook-form';
import { api } from '../../lib/api';
import {
  agruparSegredo,
  confirmarCadastro,
  depoisDoErro,
  enviarSegundoFator,
  enviarSenha,
  type EtapaTela,
  type ModoCodigo,
} from '../../lib/entrada';
import { buscarSessao, useRecarregarAoRestaurar } from '../../lib/sessao';
import { FormularioCodigo } from './formulario-codigo';
import '../../lib/validacao';

/** Entrada da equipe: senha, segundo fator (ou o cadastro dele) e códigos de recuperação. */
export function Entrar() {
  const router = useRouter();
  const [etapa, setEtapa] = useState<EtapaTela>({ tipo: 'verificando' });
  const [erro, setErro] = useState<string | null>(null);
  useRecarregarAoRestaurar();

  // Ao sair da página, o segredo e os códigos não ficam na cópia que o "voltar" restaura. Isso também
  // tira o aviso de `beforeunload`, que poderia barrar a recarga.
  useEffect(() => {
    const aoSairDaPagina = (evento: PageTransitionEvent) => {
      if (evento.persisted) flushSync(() => setEtapa({ tipo: 'verificando' }));
    };
    window.addEventListener('pagehide', aoSairDaPagina);
    return () => window.removeEventListener('pagehide', aoSairDaPagina);
  }, []);

  // Já entrou? Vai direto para as lojas.
  useEffect(() => {
    let ativo = true;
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
        aoSeguir={() => setEtapa({ tipo: 'concluida' })}
      />
    );
  }

  return (
    <>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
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

/** Título que recebe o foco quando a etapa aparece: quem usa leitor de tela percebe a troca. */
function TituloEtapa({ children }: { children: ReactNode }) {
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => titulo.current?.focus(), []);
  return (
    <h2 ref={titulo} tabIndex={-1}>
      {children}
    </h2>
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

function CodigosRecuperacao({ codigos, aoSeguir }: { codigos: string[]; aoSeguir: () => void }) {
  const [guardou, setGuardou] = useState(false);

  // A API não mostra os códigos de novo: fechar ou recarregar antes de guardar pede confirmação.
  useEffect(() => {
    if (guardou) return;
    const aoFechar = (evento: BeforeUnloadEvent) => evento.preventDefault();
    window.addEventListener('beforeunload', aoFechar);
    return () => window.removeEventListener('beforeunload', aoFechar);
  }, [guardou]);

  return (
    <section className="pilha">
      <TituloEtapa>Guarde os códigos de recuperação</TituloEtapa>
      <p>
        Sem o celular, só um destes códigos deixa você entrar. Cada um vale uma vez, e eles{' '}
        <strong>não aparecem de novo</strong>. Guarde em um gerenciador de senhas ou em papel.
      </p>
      <ul className="codigos" aria-label="Códigos de recuperação">
        {codigos.map((codigo) => (
          <li key={codigo}>{codigo}</li>
        ))}
      </ul>
      <label className="caixa">
        <input
          type="checkbox"
          checked={guardou}
          onChange={(evento) => setGuardou(evento.target.checked)}
        />
        Guardei os códigos
      </label>
      <Botao variante="primario" disabled={!guardou} onClick={aoSeguir}>
        Ir para as lojas
      </Botao>
    </section>
  );
}
