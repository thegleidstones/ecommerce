'use client';

import {
  conviteRespostaSchema,
  documentoLojaRespostaSchema,
  type LojaResposta,
  lojaRespostaSchema,
  type MotivoSuspensao,
  motivoSuspensaoSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao, Campo, Carregando, formatarDataHora } from '@ecommerce/ui/painel';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Confirmacao } from '../../../../componentes/confirmacao';
import { SeloStatus } from '../../../../componentes/selo-status';
import { abrirPainelDaLoja } from '../../../../lib/acesso-assistido';
import { api, mensagemDeErro } from '../../../../lib/api';
import { acoesDaLoja, formatarDocumento, textoConvite, tipoDoErro } from '../../../../lib/lojas';
import { useSessao } from '../../../../lib/sessao';
import { ROTULO_MOTIVO_SUSPENSAO } from '../../../../lib/textos';
import { z } from '../../../../lib/validacao';
import { AcessarPainel } from './acessar-painel';

type Acao = 'acessar' | 'ativar' | 'suspender' | 'reativar' | 'convite' | 'documento';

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
  const [motivo, setMotivo] = useState<MotivoSuspensao | ''>('');
  const [semMotivo, setSemMotivo] = useState(false);
  const [resultado, setResultado] = useState<Resultado | null>(null);

  const caixaResultado = useRef<HTMLDivElement>(null);
  const textoDocumento = useRef<HTMLSpanElement>(null);
  const campoMotivo = useRef<HTMLSelectElement>(null);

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
    }
  }

  /** Muda o status da loja. Com erro também fecha a confirmação: o aviso no alto recebe o foco. */
  async function mudarStatus(
    acao: 'ativar' | 'suspender' | 'reativar',
    texto: string | ((nova: LojaResposta) => string),
    corpo?: unknown,
  ): Promise<boolean> {
    await executar(acao, async () => {
      const nova = await api.requisitar(`/master/lojas/${id}/${acao}`, lojaRespostaSchema, {
        metodo: 'POST',
        ...(corpo === undefined ? {} : { corpo }),
      });
      setLoja(nova);
      return typeof texto === 'string' ? texto : texto(nova);
    });
    return true;
  }

  const ativar = () => mudarStatus('ativar', 'Loja ativada. A vitrine já está no ar.');

  const reativar = () =>
    mudarStatus('reativar', 'Loja reativada. A vitrine e o painel do lojista já estão abertos.');

  async function suspender(): Promise<boolean> {
    if (!motivo) {
      setSemMotivo(true);
      campoMotivo.current?.focus();
      return false;
    }
    await mudarStatus(
      'suspender',
      // Outra pessoa suspendeu antes: a API não troca o motivo gravado.
      (nova) =>
        nova.suspensao?.motivo === motivo
          ? 'Loja suspensa. A vitrine e o painel do lojista já estão fechados.'
          : 'A loja já estava suspensa, com outro motivo. O motivo não mudou.',
      { motivo },
    );
    setMotivo('');
    return true;
  }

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
          {loja.suspensao ? (
            <>
              <dt>Suspensa em</dt>
              <dd>{formatarDataHora(loja.suspensao.em)}</dd>
              <dt>Motivo</dt>
              <dd>{ROTULO_MOTIVO_SUSPENSAO[loja.suspensao.motivo]}</dd>
            </>
          ) : null}
        </dl>
        {acoes.verDocumento ? (
          <p className="dica">Cada consulta ao documento completo fica registrada.</p>
        ) : null}
      </section>

      {acoes.acessar ? (
        <AcessarPainel
          nomeLoja={loja.nome}
          ocupado={ocupado === 'acessar'}
          desabilitado={ocupado !== null}
          aoAcessar={(entrada) =>
            executar('acessar', async () => {
              await abrirPainelDaLoja(id, entrada);
              return 'Painel da loja aberto em outra aba. Ao terminar, use “Encerrar” nela.';
            })
          }
        />
      ) : null}

      {acoes.ativar ? (
        <section className="secao" aria-labelledby="titulo-ativar">
          <h2 id="titulo-ativar">Ativar loja</h2>
          <Confirmacao
            descricao="A vitrine só abre para os compradores depois da ativação."
            rotulo="Ativar loja"
            pergunta={`Ativar ${loja.nome}? A vitrine em “${loja.subdominio}” abre na hora para os compradores.`}
            rotuloConfirmar="Confirmar ativação"
            ocupado={ocupado === 'ativar'}
            desabilitado={ocupado !== null}
            aoConfirmar={ativar}
          />
        </section>
      ) : null}

      {acoes.suspender ? (
        <section className="secao" aria-labelledby="titulo-suspender">
          <h2 id="titulo-suspender">Suspender loja</h2>
          <Confirmacao
            descricao="Fecha a vitrine e o painel do lojista. Dá para reativar depois."
            rotulo="Suspender loja"
            pergunta={`Suspender ${loja.nome}? A vitrine e o painel do lojista fecham na hora. Pagamentos já feitos continuam sendo confirmados, mas o lojista não consegue enviar pedidos nem devolver dinheiro. O dono recebe um e-mail, sem o motivo.`}
            rotuloConfirmar="Confirmar suspensão"
            variante="perigo"
            ocupado={ocupado === 'suspender'}
            desabilitado={ocupado !== null}
            aoConfirmar={suspender}
          >
            <Campo
              id="motivo"
              rotulo="Motivo"
              dica="Só a equipe da plataforma vê."
              erro={semMotivo ? 'Escolha o motivo.' : undefined}
            >
              {(atributos) => (
                <select
                  {...atributos}
                  ref={campoMotivo}
                  required
                  value={motivo}
                  disabled={ocupado !== null}
                  onChange={(evento) => {
                    setMotivo(motivoSuspensaoSchema.safeParse(evento.target.value).data ?? '');
                    setSemMotivo(false);
                  }}
                >
                  <option value="">Escolha…</option>
                  {motivoSuspensaoSchema.options.map((opcao) => (
                    <option key={opcao} value={opcao}>
                      {ROTULO_MOTIVO_SUSPENSAO[opcao]}
                    </option>
                  ))}
                </select>
              )}
            </Campo>
          </Confirmacao>
        </section>
      ) : null}

      {acoes.reativar ? (
        <section className="secao" aria-labelledby="titulo-reativar">
          <h2 id="titulo-reativar">Reativar loja</h2>
          <Confirmacao
            descricao="A vitrine e o painel do lojista estão fechados."
            rotulo="Reativar loja"
            pergunta={`Reativar ${loja.nome}? A vitrine em “${loja.subdominio}” e o painel do lojista abrem na hora. O dono recebe um e-mail.`}
            rotuloConfirmar="Confirmar reativação"
            ocupado={ocupado === 'reativar'}
            desabilitado={ocupado !== null}
            aoConfirmar={reativar}
          />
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
