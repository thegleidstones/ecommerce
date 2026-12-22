import { type ConteudoEmail, montarEmail, nomeNoCabecalho, paragrafo } from './base.js';
import { blocosRastreio, type DadosEntrega } from './rastreio.js';

/** Primeira postagem do pedido (um e-mail só, mesmo com vários volumes). */
export function pedidoEnviado(dados: DadosEntrega): ConteudoEmail {
  const aviso = dados.parcial
    ? 'Uma parte do seu pedido já está com a transportadora. O restante ainda não foi enviado.'
    : 'O seu pedido já está com a transportadora.';
  const semCodigo =
    'O código de rastreio ainda não está disponível. Ele aparece depois na página do pedido.';
  return montarEmail(dados, {
    assunto: `Pedido enviado: nº ${dados.numero} na ${nomeNoCabecalho(dados.lojaNome)}`,
    titulo: dados.parcial ? 'Uma parte do seu pedido foi enviada' : 'O seu pedido foi enviado',
    blocos: [
      { html: paragrafo(aviso), texto: aviso },
      ...blocosRastreio(dados),
      ...(dados.rastreios.length === 0 ? [{ html: paragrafo(semCodigo), texto: semCodigo }] : []),
    ],
  });
}
