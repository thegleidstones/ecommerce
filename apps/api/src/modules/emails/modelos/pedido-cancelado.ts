import type { MetodoPagamento } from '@ecommerce/contratos';
import {
  type ConteudoEmail,
  type DadosEmailPedido,
  montarEmail,
  nomeNoCabecalho,
  paragrafo,
  reais,
} from './base.js';

export interface DadosPedidoCancelado extends DadosEmailPedido {
  metodo: MetodoPagamento;
  /** O dinheiro já tinha voltado antes do cancelamento (estorno no provedor ou contestação). */
  jaDevolvido: boolean;
}

/** Pedido pago cancelado pela loja. Não promete data: a devolução ainda pode falhar no provedor. */
export function pedidoCancelado(dados: DadosPedidoCancelado): ConteudoEmail {
  const avisos = ['A loja cancelou este pedido, e os produtos não serão enviados.'];
  if (dados.jaDevolvido) {
    avisos.push('O pagamento deste pedido já tinha sido devolvido.');
  } else {
    avisos.push(
      `A devolução do valor total, ${reais(dados.totalCentavos)}, foi pedida ao provedor do pagamento.`,
    );
    if (dados.metodo === 'cartao') {
      avisos.push('No cartão, ela pode levar até 10 dias úteis para aparecer na fatura.');
    }
    avisos.push('Se o valor não voltar, fale com a loja.');
  }
  return montarEmail(dados, {
    assunto: `Pedido cancelado: nº ${dados.numero} na ${nomeNoCabecalho(dados.lojaNome)}`,
    titulo: 'Pedido cancelado',
    blocos: avisos.map((aviso) => ({ html: paragrafo(aviso), texto: aviso })),
  });
}
