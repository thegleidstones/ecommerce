import type { MetodoPagamento } from '@ecommerce/contratos';
import {
  botao,
  type ConteudoEmail,
  type DadosEmailPedido,
  dataHora,
  escapar,
  montarEmail,
  nomeNoCabecalho,
  paragrafo,
} from './base.js';

export interface DadosPedidoRecebido extends DadosEmailPedido {
  metodo: MetodoPagamento;
  /** Até quando dá para pagar. */
  prazo: Date;
  pixCopiaCola: string | null;
  urlPagamento: string | null;
}

/** Pedido criado e com cobrança: traz o que falta para pagar (código Pix ou botão da fatura). */
export function pedidoRecebido(dados: DadosPedidoRecebido): ConteudoEmail {
  const prazo = `O pedido fica reservado para você até ${dataHora(dados.prazo)}.`;
  return montarEmail(dados, {
    assunto: `Recebemos o pedido nº ${dados.numero} na ${nomeNoCabecalho(dados.lojaNome)}`,
    titulo: 'Recebemos o seu pedido. Falta o pagamento',
    blocos: [{ html: paragrafo(prazo), texto: prazo }, comoPagar(dados)],
  });
}

function comoPagar(dados: DadosPedidoRecebido): { html: string; texto: string } {
  if (dados.metodo === 'pix' && dados.pixCopiaCola) {
    const instrucao =
      'No aplicativo do seu banco, escolha Pix copia e cola e cole o código abaixo:';
    return {
      html:
        paragrafo(instrucao) +
        `<p style="margin:0 0 16px;padding:12px;background:#f4f4f5;border:1px solid #d4d4d8;border-radius:6px;font-family:Consolas,Menlo,monospace;font-size:14px;line-height:20px;color:#18181b;word-break:break-all">${escapar(dados.pixCopiaCola)}</p>`,
      texto: `${instrucao}\n${dados.pixCopiaCola}`,
    };
  }
  if (dados.metodo === 'cartao' && dados.urlPagamento?.startsWith('https://')) {
    const instrucao = 'Pague com cartão na página segura do provedor de pagamento.';
    return {
      html: paragrafo(instrucao) + botao(dados.urlPagamento, 'Pagar com cartão'),
      texto: `${instrucao}\n${dados.urlPagamento}`,
    };
  }
  const semLink = 'Para pagar, volte à página do pedido.';
  return { html: paragrafo(semLink), texto: semLink };
}
