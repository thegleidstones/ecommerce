'use client';

import {
  conviteRespostaSchema,
  documentoLojaRespostaSchema,
  type LojaResposta,
  lojaRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao, Carregando, formatarDataHora } from '@ecommerce/ui/painel';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { SeloStatus } from '../../../../componentes/selo-status';
import { api, mensagemDeErro } from '../../../../lib/api';
import { acoesDaLoja, formatarDocumento, textoConvite, tipoDoErro } from '../../../../lib/lojas';
import { useSessao } from '../../../../lib/sessao';
import { z } from '../../../../lib/validacao';

type Acao = 'ativar' | 'convite' | 'documento';

interface Resultado {
  tipo: 'sucesso' | 'alerta' | 'erro';
  texto: string;
}

export function DetalheLoja() {
  const id = useSearchParams().get('id') ?? '';
  return (
    <>
      <p>
        <Link href="/lojas">Voltar às lojas</Link>
      </p>
      {z.uuid().safeParse(id).success ? (
        // `key`: outra loja recomeça do zero, sem o documento revelado da anterior.
        <Loja key={id} id={id} />
      ) : (
        <Aviso tipo="erro">Loja não encontrada.</Aviso>
      )}
    </>
  );
}

function Loja({ id }: { id: string }) {
  const { pode } = useSessao();
  const [loja, setLoja] = useState<LojaResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  // Só no estado: some ao sair da tela. Cada consulta fica na auditoria.
  const [documento, setDocumento] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<Acao | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [resultado, setResultado] = useState<Resultado | null>(null);

  const caixaResultado = useRef<HTMLDivElement>(null);
  const textoDocumento = useRef<HTMLSpanElement>(null);
  const perguntaAtivar = useRef<HTMLParagraphElement>(null);
  const botaoAtivar = useRef<HTMLDivElement>(null);
  const voltouDaConfirmacao = useRef(false);

  useEffect(() => {
    const controle = new AbortController();
    api
      .requisitar(`/master/lojas/${id}`, lojaRespostaSchema, { sinal: controle.signal })
      .then((resposta) => {
        if (!controle.signal.aborted) setLoja(resposta);
      })
      .catch((falha: unknown) => {
        if (!controle.signal.aborted) setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
  }, [id]);

  // O botão clicado some ou é desabilitado: sem levar o foco, quem usa o teclado se perde.
  useEffect(() => {
    if (resultado) caixaResultado.current?.focus();
  }, [resultado]);

  useEffect(() => {
    if (documento) textoDocumento.current?.focus();
  }, [documento]);

  useEffect(() => {
    if (confirmando) {
      perguntaAtivar.current?.focus();
    } else if (voltouDaConfirmacao.current) {
      voltouDaConfirmacao.current = false;
      botaoAtivar.current?.querySelector('button')?.focus();
    }
  }, [confirmando]);

  /** Uma ação por vez; o texto devolvido (ou o erro) vira o resultado no alto da tela. */
  async function executar(acao: Acao, chamar: () => Promise<string | null>) {
    setOcupado(acao);
    setResultado(null);
    try {
      const texto = await chamar();
      if (texto) setResultado({ tipo: 'sucesso', texto });
    } catch (falha) {
      setResultado({ tipo: tipoDoErro(falha), texto: mensagemDeErro(falha) });
    } finally {
      setOcupado(null);
      setConfirmando(false);
    }
  }

  const ativar = () =>
    executar('ativar', async () => {
      setLoja(
        await api.requisitar(`/master/lojas/${id}/ativar`, lojaRespostaSchema, { metodo: 'POST' }),
      );
      return 'Loja ativada. A vitrine já está no ar.';
    });

  const convidar = () =>
    executar('convite', async () =>
      textoConvite(
        await api.requisitar(`/master/lojas/${id}/convite`, conviteRespostaSchema, {
          metodo: 'POST',
        }),
      ),
    );

  const verDocumento = () =>
    executar('documento', async () => {
      const resposta = await api.requisitar(
        `/master/lojas/${id}/documento`,
        documentoLojaRespostaSchema,
      );
      setDocumento(formatarDocumento(resposta.documento));
      return null;
    });

  if (erro) return <Aviso tipo="erro">{erro}</Aviso>;
  if (!loja) return <Carregando />;

  const acoes = acoesDaLoja(loja, pode);
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>{loja.nome}</h1>
        <SeloStatus status={loja.status} />
      </div>

      {resultado ? (
        <div ref={caixaResultado} tabIndex={-1}>
          <Aviso tipo={resultado.tipo}>{resultado.texto}</Aviso>
        </div>
      ) : null}

      <section className="secao" aria-labelledby="titulo-dados">
        <h2 id="titulo-dados">Dados da loja</h2>
        <dl className="dados">
          <dt>Subdomínio</dt>
          <dd>{loja.subdominio}</dd>
          <dt>Documento</dt>
          <dd className="linha" style={{ alignItems: 'center' }}>
            <span ref={textoDocumento} tabIndex={-1}>
              {documento ?? loja.documentoMascarado}
            </span>
            {acoes.verDocumento && !documento ? (
              <Botao
                ocupado={ocupado === 'documento'}
                disabled={ocupado !== null}
                onClick={() => void verDocumento()}
              >
                Ver documento
              </Botao>
            ) : null}
          </dd>
          <dt>Cadastro</dt>
          <dd>{formatarDataHora(loja.criadaEm)}</dd>
          <dt>Ativação</dt>
          <dd>{loja.ativadaEm ? formatarDataHora(loja.ativadaEm) : 'Ainda não ativada'}</dd>
        </dl>
        {acoes.verDocumento ? (
          <p className="dica">Cada consulta ao documento completo fica registrada.</p>
        ) : null}
      </section>

      {acoes.ativar ? (
        <section className="secao" aria-labelledby="titulo-ativar">
          <h2 id="titulo-ativar">Ativar loja</h2>
          {confirmando ? (
            <div className="pilha">
              <p ref={perguntaAtivar} tabIndex={-1}>
                Ativar {loja.nome}? A vitrine em “{loja.subdominio}” abre na hora para os
                compradores.
              </p>
              <div className="linha">
                <Botao
                  variante="primario"
                  ocupado={ocupado === 'ativar'}
                  disabled={ocupado !== null}
                  onClick={() => void ativar()}
                >
                  Confirmar ativação
                </Botao>
                <Botao
                  disabled={ocupado !== null}
                  onClick={() => {
                    voltouDaConfirmacao.current = true;
                    setConfirmando(false);
                  }}
                >
                  Voltar
                </Botao>
              </div>
            </div>
          ) : (
            <div ref={botaoAtivar}>
              <p>A vitrine só abre para os compradores depois da ativação.</p>
              <Botao disabled={ocupado !== null} onClick={() => setConfirmando(true)}>
                Ativar loja
              </Botao>
            </div>
          )}
        </section>
      ) : null}

      {acoes.convidar ? (
        <section className="secao" aria-labelledby="titulo-convite">
          <h2 id="titulo-convite">Convite do dono</h2>
          <p>
            Para o dono que ainda não definiu a senha. O link vai só para o e-mail dele, e o convite
            anterior deixa de valer.
          </p>
          <Botao
            ocupado={ocupado === 'convite'}
            disabled={ocupado !== null}
            onClick={() => void convidar()}
          >
            Reenviar convite
          </Botao>
        </section>
      ) : null}
    </>
  );
}
