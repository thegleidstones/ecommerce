import { type ConteudoEmail, montarEmail, nomeNoCabecalho, paragrafo } from './base.js';
import { blocosRastreio, type DadosEntrega } from './rastreio.js';

/** Todos os volumes enviados foram entregues, segundo a transportadora. */
export function pedidoEntregue(dados: DadosEntrega): ConteudoEmail {
  const aviso = dados.parcial
    ? 'A transportadora informou a entrega de uma parte do seu pedido. Para saber do restante, fale com a loja.'
    : 'A transportadora informou que o seu pedido foi entregue. Se você não o recebeu, fale com a loja.';
  return montarEmail(dados, {
    assunto: `Pedido entregue: nº ${dados.numero} na ${nomeNoCabecalho(dados.lojaNome)}`,
    titulo: dados.parcial ? 'Uma parte do seu pedido foi entregue' : 'O seu pedido foi entregue',
    blocos: [{ html: paragrafo(aviso), texto: aviso }, ...blocosRastreio(dados)],
  });
}
