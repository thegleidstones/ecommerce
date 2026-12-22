'use client';

import { useEffect, useRef, useState } from 'react';
import { irParaFim, minutosRestantes } from '../lib/acesso-assistido';
import { api, mensagemDeErro } from '../lib/api';
import type { SessaoEquipe } from '../lib/sessao';
import { Aviso } from './aviso';
import { Botao } from './botao';

const MINUTOS_DO_AVISO = 5;

function textoDoTempo(minutos: number): string {
  return minutos <= 1 ? 'Menos de 1 minuto' : `${minutos} minutos restantes`;
}

/** Faixa do acesso assistido (etapa 7, fatia 5b), sempre visível no topo: loja, tempo e "Encerrar". */
export function FaixaAcesso({ loja, fimEm }: Pick<SessaoEquipe, 'loja' | 'fimEm'>) {
  const [minutos, setMinutos] = useState(() => minutosRestantes(fimEm, Date.now()));
  const [anuncio, setAnuncio] = useState('');
  const [confirmando, setConfirmando] = useState(false);
  const [encerrando, setEncerrando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const pergunta = useRef<HTMLParagraphElement>(null);
  const caixaBotao = useRef<HTMLSpanElement>(null);
  const voltou = useRef(false);

  // Sempre contra o relógio: em segundo plano, o navegador atrasa o intervalo.
  useEffect(() => {
    const conferir = () => {
      const agora = Date.now();
      setMinutos(minutosRestantes(fimEm, agora));
      if (agora >= fimEm) irParaFim('tempo');
    };
    conferir();
    const intervalo = window.setInterval(conferir, 1000);
    document.addEventListener('visibilitychange', conferir);
    return () => {
      window.clearInterval(intervalo);
      document.removeEventListener('visibilitychange', conferir);
    };
  }, [fimEm]);

  // Só na entrada e no fim: um anúncio por minuto atrapalharia quem usa leitor de tela. Entra depois da
  // primeira renderização porque a região só é lida quando o texto muda.
  const acabando = minutos <= MINUTOS_DO_AVISO;
  useEffect(() => {
    setAnuncio(
      acabando
        ? 'O acesso de suporte termina em menos de 5 minutos. Salve o que estiver fazendo.'
        : `Você está no painel de ${loja.nome} com o acesso de suporte.`,
    );
  }, [acabando, loja.nome]);

  // O botão clicado some: sem levar o foco, quem usa o teclado se perde.
  useEffect(() => {
    if (confirmando) pergunta.current?.focus();
    else if (voltou.current) {
      voltou.current = false;
      caixaBotao.current?.querySelector('button')?.focus();
    }
  }, [confirmando]);

  async function encerrar() {
    setErro(null);
    setEncerrando(true);
    try {
      await api.executar('/painel/acesso-assistido/encerrar', { metodo: 'POST' });
      irParaFim('encerrado');
    } catch (falha) {
      // Sem a confirmação da API, o acesso pode continuar aberto: a tela fica.
      setErro(mensagemDeErro(falha));
      setEncerrando(false);
    }
  }

  return (
    <section className="faixa-acesso" aria-label="Acesso de suporte">
      <div className="faixa-acesso-linha">
        <p className="faixa-acesso-loja" title={loja.nome}>
          <strong>Acesso de suporte</strong> {loja.nome}
        </p>
        {loja.status === 'suspensa' ? (
          <span className="etiqueta etiqueta-alerta">Suspensa</span>
        ) : null}
        <span className={acabando ? 'faixa-acesso-tempo-final' : undefined}>
          {textoDoTempo(minutos)}
        </span>
        {confirmando ? null : (
          <span ref={caixaBotao}>
            <Botao onClick={() => setConfirmando(true)}>Encerrar</Botao>
          </span>
        )}
      </div>
      <p className="so-leitor" role="status">
        {anuncio}
      </p>
      {confirmando ? (
        <div className="faixa-acesso-linha">
          <p ref={pergunta} tabIndex={-1} className="faixa-acesso-loja faixa-acesso-pergunta">
            Encerrar o acesso? O que não foi salvo se perde.
          </p>
          <Botao variante="perigo" ocupado={encerrando} onClick={() => void encerrar()}>
            {encerrando ? 'Encerrando…' : 'Confirmar'}
          </Botao>
          <Botao
            disabled={encerrando}
            onClick={() => {
              voltou.current = true;
              setErro(null);
              setConfirmando(false);
            }}
          >
            Voltar
          </Botao>
        </div>
      ) : null}
      {erro ? (
        <div className="faixa-acesso-linha">
          <Aviso tipo="erro">Não foi possível encerrar: {erro}</Aviso>
        </div>
      ) : null}
    </section>
  );
}
