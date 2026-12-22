import type { MetodoPagamento } from '@ecommerce/contratos';
import {
  type ConteudoEmail,
  type DadosEmailPedido,
  montarEmail,
  nomeNoCabecalho,
  paragrafo,
} from './base.js';

export interface DadosPedidoExpirado extends DadosEmailPedido {
  metodo: MetodoPagamento;
}

/**
 * Prazo de pagamento vencido. O pedido pode expirar sem resposta do provedor: o texto não afirma que
 * nada foi cobrado.
 */
export function pedidoExpirado(dados: DadosPedidoExpirado): ConteudoEmail {
  const cobranca = dados.metodo === 'pix' ? 'o código Pix' : 'a fatura';
  const avisos = [
    'O prazo para pagar este pedido acabou, e os produtos não estão mais reservados para você.',
    `Não use mais ${cobranca} deste pedido. Se você já pagou, não pague de novo: espere a confirmação do pagamento.`,
    'Para comprar os produtos, faça outro pedido na loja.',
  ];
  return montarEmail(dados, {
    assunto: `O prazo de pagamento acabou: pedido nº ${dados.numero} na ${nomeNoCabecalho(dados.lojaNome)}`,
    titulo: 'O prazo de pagamento acabou',
    blocos: avisos.map((aviso) => ({ html: paragrafo(aviso), texto: aviso })),
  });
}
