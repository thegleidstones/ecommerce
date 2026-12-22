'use client';

import type { PedidoDetalhePainel } from '@ecommerce/contratos';
import { Botao } from '../../../../componentes/botao';
import { secaoCancelamento, valorDoCancelamento } from '../../../../lib/cancelamento';
import { formatarReais } from '../../../../lib/formatos';

/*
 * Seção "Cancelar pedido" do detalhe (etapa 5, fatia 9b). Só exibe: o `DetalhePedido` é dono do
 * estado e da chamada, como no envio e no estorno.
 */

/** Valor de `ocupado` e de `confirmando` do cancelamento do pedido. */
export const CANCELAMENTO_PEDIDO = 'pedido-cancelar';

interface PropsCancelamento {
  pedido: PedidoDetalhePainel;
  /** Permissão `pedidos.cancelar` (dono e gerente). */
  podeCancelar: boolean;
  ocupado: string | null;
  confirmando: string | null;
  aoPedirConfirmacao: (chave: string | null) => void;
  aoCancelar: () => void;
}

export function Cancelamento({
  pedido,
  podeCancelar,
  ocupado,
  confirmando,
  aoPedirConfirmacao,
  aoCancelar,
}: PropsCancelamento) {
  const secao = secaoCancelamento(pedido, podeCancelar);
  if (!secao) return null;
  const valor = valorDoCancelamento(pedido.pagamentos);
  return (
    <section className="secao" aria-labelledby="secao-cancelamento">
      <h2 id="secao-cancelamento">Cancelar pedido</h2>
      {secao.tipo === 'impedido' ? (
        <p>
          {secao.texto}
          {secao.motivo === 'etiqueta_ativa' ? (
            <>
              {' '}
              <a href="#secao-envio">Ir para o envio</a>
            </>
          ) : null}
        </p>
      ) : confirmando === CANCELAMENTO_PEDIDO ? (
        <div className="pilha">
          <p>
            Cancelar o pedido {pedido.numero}?{' '}
            {valor === null
              ? 'O dinheiro já voltou ao comprador.'
              : `O comprador recebe ${formatarReais(valor)} de volta, pelo provedor do pagamento.`}{' '}
            Os itens voltam ao estoque. O cancelamento não se desfaz.
          </p>
          <p>
            <strong>Se você já enviou por fora da plataforma, não cancele.</strong>
          </p>
          <div className="linha">
            <Botao
              variante="perigo"
              ocupado={ocupado === CANCELAMENTO_PEDIDO}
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
      ) : (
        <div className="linha">
          <Botao
            disabled={ocupado !== null}
            onClick={() => aoPedirConfirmacao(CANCELAMENTO_PEDIDO)}
          >
            Cancelar pedido
          </Botao>
        </div>
      )}
    </section>
  );
}
