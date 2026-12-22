import {
  type ConteudoEmail,
  type DadosEmailPedido,
  montarEmail,
  nomeNoCabecalho,
  paragrafo,
} from './base.js';

/** Pagamento confirmado. */
export function pedidoPago(dados: DadosEmailPedido): ConteudoEmail {
  const aviso = 'A loja já pode separar os seus produtos para o envio.';
  return montarEmail(dados, {
    assunto: `Pagamento confirmado: pedido nº ${dados.numero} na ${nomeNoCabecalho(dados.lojaNome)}`,
    titulo: 'Pagamento confirmado',
    blocos: [{ html: paragrafo(aviso), texto: aviso }],
  });
}
