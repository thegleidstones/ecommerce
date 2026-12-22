'use client';

import type {
  CompraEnvioEntrada,
  EnvioPainel,
  OpcaoFrete,
  PedidoDetalhePainel,
} from '@ecommerce/contratos';
import { type FormEvent, useState } from 'react';
import { Aviso } from '../../../../componentes/aviso';
import { Botao } from '../../../../componentes/botao';
import { Campo } from '../../../../componentes/campo';
import {
  acoesEnvio,
  CLASSE_ESTADO_ENVIO,
  mensagemErroDoEnvio,
  ROTULO_ESTADO_ENVIO,
  ROTULO_ESTADO_ETIQUETA,
  validarChaveNfe,
  volumesAPostar,
} from '../../../../lib/envios';
import { formatarDataHora, formatarNumero, formatarReais } from '../../../../lib/formatos';

/*
 * Seção "Envio" do detalhe do pedido (etapa 5, fatia 8d-b). Só exibe e coleta: o `DetalhePedido`
 * é dono do estado (ocupado, resultado, opções de serviço) e das chamadas, como no estorno.
 */

/** Valores de `ocupado` das ações do envio (o mesmo estado trava os botões do estorno). */
export const OCUPADO_ENVIO = {
  compra: 'envio-compra',
  impressao: 'envio-impressao',
  cancelamento: 'envio-cancelamento',
} as const;

/** Valor de `confirmando` da confirmação do cancelamento. */
export const CONFIRMAR_CANCELAMENTO_ENVIO = 'envio-cancelar';

interface PropsEnvio {
  pedido: PedidoDetalhePainel;
  /** Permissão `envios.gerir` (dono e gerente). */
  podeGerir: boolean;
  ocupado: string | null;
  confirmando: string | null;
  /** Cotação nova para escolher o serviço (depois de um 409 `servico_obrigatorio`); null: não pedida. */
  opcoes: OpcaoFrete[] | null;
  aoComprar: (corpo: CompraEnvioEntrada) => void;
  aoImprimir: () => void;
  aoPedirConfirmacao: (chave: string | null) => void;
  aoCancelar: () => void;
}

export function Envio({ pedido, podeGerir, ...props }: PropsEnvio) {
  const { envio } = pedido;
  if (!envio && !pedido.podeGerirEnvio) return null;
  const acoes = acoesEnvio(envio, pedido.podeGerirEnvio, podeGerir);
  return (
    <section className="secao" aria-labelledby="secao-envio">
      <h2 id="secao-envio">Envio</h2>
      {envio ? <CartaoEnvio envio={envio} /> : <p>Nenhuma etiqueta comprada ainda.</p>}
      {!podeGerir ? <p>Só o dono ou o gerente compram, imprimem e cancelam etiquetas.</p> : null}
      {acoes.imprimir || acoes.cancelar ? (
        <AcoesEtiqueta
          imprimir={acoes.imprimir}
          cancelar={acoes.cancelar}
          ocupado={props.ocupado}
          confirmando={props.confirmando}
          aoImprimir={props.aoImprimir}
          aoPedirConfirmacao={props.aoPedirConfirmacao}
          aoCancelar={props.aoCancelar}
        />
      ) : null}
      {acoes.comprar || acoes.tentarDeNovo ? (
        <FormularioCompra
          tentarDeNovo={acoes.tentarDeNovo}
          freteCentavos={pedido.freteCentavos}
          opcoes={props.opcoes}
          ocupado={props.ocupado}
          aoComprar={props.aoComprar}
        />
      ) : null}
    </section>
  );
}

function CartaoEnvio({ envio }: { envio: EnvioPainel }) {
  const total = envio.etiquetas.length;
  const aPostar = volumesAPostar(envio);
  return (
    <div className="cartao">
      <div className="integracao-topo">
        <strong>
          {envio.nome}
          {envio.transportadora ? ` · ${envio.transportadora}` : null}
        </strong>
        <span className={CLASSE_ESTADO_ENVIO[envio.estado]}>
          {ROTULO_ESTADO_ENVIO[envio.estado]}
        </span>
      </div>
      <dl>
        <dt>Documento</dt>
        <dd>
          {envio.documento.tipo === 'nfe'
            ? `NF-e${envio.documento.finalChave ? ` terminada em ${envio.documento.finalChave}` : ''}`
            : 'Declaração de conteúdo'}
        </dd>
        <dt>Pedida em</dt>
        <dd>{formatarDataHora(envio.solicitadoEm)}</dd>
      </dl>
      {envio.erroCodigo ? (
        <Aviso tipo={envio.estado === 'falhou' ? 'erro' : 'alerta'}>
          {mensagemErroDoEnvio(envio)}
        </Aviso>
      ) : null}
      {aPostar > 0 ? (
        <Aviso tipo="alerta">
          Falta postar {formatarNumero(aPostar)} {aPostar === 1 ? 'volume' : 'volumes'}.
        </Aviso>
      ) : null}
      {total > 0 ? (
        <ul className="cartoes" aria-label="Etiquetas">
          {envio.etiquetas.map((etiqueta) => (
            <li key={etiqueta.volume} className="cartao">
              <strong>
                Volume {formatarNumero(etiqueta.volume + 1)} de {formatarNumero(total)}
              </strong>
              <dl>
                <dt>Situação</dt>
                <dd>{ROTULO_ESTADO_ETIQUETA[etiqueta.estado]}</dd>
                {etiqueta.rastreio ? (
                  <>
                    <dt>Rastreio</dt>
                    <dd>
                      {etiqueta.urlRastreio ? (
                        <a href={etiqueta.urlRastreio} target="_blank" rel="noopener noreferrer">
                          {etiqueta.rastreio}
                          <span className="so-leitor"> (abre em outra aba)</span>
                        </a>
                      ) : (
                        etiqueta.rastreio
                      )}
                    </dd>
                  </>
                ) : etiqueta.estado === 'postada' ? (
                  <>
                    <dt>Rastreio</dt>
                    <dd>O código pode levar até 1 dia útil.</dd>
                  </>
                ) : null}
                {etiqueta.protocolo ? (
                  <>
                    <dt>Protocolo</dt>
                    <dd>{etiqueta.protocolo}</dd>
                  </>
                ) : null}
              </dl>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function AcoesEtiqueta({
  imprimir,
  cancelar,
  ocupado,
  confirmando,
  aoImprimir,
  aoPedirConfirmacao,
  aoCancelar,
}: {
  imprimir: boolean;
  cancelar: boolean;
  ocupado: string | null;
  confirmando: string | null;
  aoImprimir: () => void;
  aoPedirConfirmacao: (chave: string | null) => void;
  aoCancelar: () => void;
}) {
  if (cancelar && confirmando === CONFIRMAR_CANCELAMENTO_ENVIO) {
    return (
      <div className="pilha">
        <p>
          Cancelar as etiquetas? Etiqueta já postada não cancela. Pelo Melhor Envio, o valor volta à
          carteira em até 12 h.
        </p>
        <div className="linha">
          <Botao
            variante="perigo"
            ocupado={ocupado === OCUPADO_ENVIO.cancelamento}
            disabled={ocupado !== null}
            onClick={aoCancelar}
          >
            Confirmar cancelamento
          </Botao>
          <Botao disabled={ocupado !== null} onClick={() => aoPedirConfirmacao(null)}>
            Voltar
          </Botao>
        </div>
      </div>
    );
  }
  return (
    <div className="linha">
      {imprimir ? (
        <Botao
          variante="primario"
          ocupado={ocupado === OCUPADO_ENVIO.impressao}
          disabled={ocupado !== null}
          onClick={aoImprimir}
        >
          Imprimir etiquetas
        </Botao>
      ) : null}
      {cancelar ? (
        <Botao
          disabled={ocupado !== null}
          onClick={() => aoPedirConfirmacao(CONFIRMAR_CANCELAMENTO_ENVIO)}
        >
          Cancelar etiquetas
        </Botao>
      ) : null}
    </div>
  );
}

function textoPrazo(dias: number): string {
  return dias === 1 ? 'até 1 dia' : `até ${formatarNumero(dias)} dias`;
}

function FormularioCompra({
  tentarDeNovo,
  freteCentavos,
  opcoes,
  ocupado,
  aoComprar,
}: {
  tentarDeNovo: boolean;
  freteCentavos: number;
  opcoes: OpcaoFrete[] | null;
  ocupado: string | null;
  aoComprar: (corpo: CompraEnvioEntrada) => void;
}) {
  const [tipo, setTipo] = useState<'declaracao' | 'nfe'>('declaracao');
  const [chave, setChave] = useState('');
  const [erroChave, setErroChave] = useState<string | undefined>();
  const [servicoId, setServicoId] = useState<string | null>(null);
  const [erroServico, setErroServico] = useState<string | null>(null);
  // Só vale o serviço que está na cotação atual (uma cotação nova pode tê-lo tirado).
  const escolhido = opcoes?.find((o) => o.id === servicoId) ?? null;
  const semOpcoes = opcoes !== null && opcoes.length === 0;

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    let documento: CompraEnvioEntrada['documento'] = { tipo: 'declaracao' };
    if (tipo === 'nfe') {
      const erro = validarChaveNfe(chave);
      setErroChave(erro ?? undefined);
      if (erro) return;
      documento = { tipo: 'nfe', chave: chave.replace(/\D/g, '') };
    }
    if (opcoes && !escolhido) {
      setErroServico('Escolha o serviço de frete.');
      return;
    }
    setErroServico(null);
    aoComprar(escolhido ? { documento, servicoId: escolhido.id } : { documento });
  }

  return (
    <form className="pilha" onSubmit={enviar} noValidate>
      <fieldset className="grupo">
        <legend>Documento da carga</legend>
        <div className="pilha" style={{ gap: 'var(--espaco-1)' }}>
          <label className="caixa">
            <input
              type="radio"
              name="documento-envio"
              value="declaracao"
              checked={tipo === 'declaracao'}
              onChange={() => setTipo('declaracao')}
            />
            Declaração de conteúdo
          </label>
          <label className="caixa">
            <input
              type="radio"
              name="documento-envio"
              value="nfe"
              checked={tipo === 'nfe'}
              onChange={() => setTipo('nfe')}
            />
            NF-e
          </label>
        </div>
      </fieldset>
      {tipo === 'nfe' ? (
        <Campo
          id="chave-nfe"
          rotulo="Chave de acesso da NF-e"
          erro={erroChave}
          dica="Os 44 dígitos da chave; espaços são ignorados."
        >
          {(a) => (
            <input
              {...a}
              inputMode="numeric"
              autoComplete="off"
              maxLength={80}
              value={chave}
              onChange={(e) => {
                setChave(e.target.value);
                if (erroChave) setErroChave(undefined);
              }}
            />
          )}
        </Campo>
      ) : null}
      {opcoes ? (
        semOpcoes ? (
          <Aviso tipo="alerta">Nenhuma transportadora atende este CEP agora.</Aviso>
        ) : (
          <fieldset className="grupo" aria-describedby={erroServico ? 'servico-erro' : undefined}>
            <legend>Serviço de frete da etiqueta</legend>
            <div className="pilha" style={{ gap: 'var(--espaco-1)' }}>
              {opcoes.map((opcao) => (
                <label key={opcao.id} className="caixa">
                  <input
                    type="radio"
                    name="servico-envio"
                    value={opcao.id}
                    checked={servicoId === opcao.id}
                    onChange={() => {
                      setServicoId(opcao.id);
                      setErroServico(null);
                    }}
                  />
                  {opcao.nome}
                  {opcao.transportadora ? ` · ${opcao.transportadora}` : null} ·{' '}
                  {textoPrazo(opcao.prazoDias)} · {formatarReais(opcao.valorCentavos)}
                </label>
              ))}
            </div>
            {erroServico ? (
              <p id="servico-erro" className="campo-erro">
                {erroServico}
              </p>
            ) : null}
          </fieldset>
        )
      ) : null}
      {escolhido ? (
        <p>
          O comprador pagou {formatarReais(freteCentavos)} de frete; esta etiqueta custa{' '}
          {formatarReais(escolhido.valorCentavos)}.
        </p>
      ) : null}
      <p className="dica">
        Qual documento usar é decisão fiscal da loja: confirme com o seu contador. O valor sai do
        saldo da sua carteira no Melhor Envio.
      </p>
      <div className="linha">
        <Botao
          type="submit"
          variante="primario"
          ocupado={ocupado === OCUPADO_ENVIO.compra}
          disabled={ocupado !== null || semOpcoes}
        >
          {tentarDeNovo ? 'Tentar de novo' : 'Comprar etiqueta'}
        </Botao>
      </div>
    </form>
  );
}
