import type { MotivoDivergencia } from '@ecommerce/contratos';
import {
  botao,
  type ConteudoEmail,
  montarMoldura,
  nomeNoCabecalho,
  paragrafo,
  reais,
  umaLinha,
} from './base.js';

/** O que aconteceu. `valorCentavos` é o que o comprador pagou. */
export type FatoAviso =
  | { aviso: 'pedido_pago' | 'contestacao_aberta'; valorCentavos: number }
  | {
      aviso: 'pagamento_divergente';
      motivo: MotivoDivergencia;
      cobradoCentavos: number;
      valorCentavos: number;
    }
  | { aviso: 'contestacao_encerrada'; desfecho: 'ganha' | 'perdida'; valorCentavos: number }
  | { aviso: 'estornado_fora'; valorCentavos: number; pedidoPago: boolean };

/** Nada do comprador: nem nome, contato ou endereço. */
export interface DadosAvisoLojista {
  plataforma: string;
  lojaNome: string;
  numero: number;
  /** Página do pedido no painel. */
  link: string;
  fato: FatoAviso;
}

interface Textos {
  titulo: string;
  ocorrido: string;
  /** O mesmo para dono e gerente: quando só o dono resolve, o texto diz isso. */
  oQueFazer: string;
}

function textosDaDivergencia(
  pedido: string,
  fato: Extract<FatoAviso, { aviso: 'pagamento_divergente' }>,
): string {
  const valor = reais(fato.valorCentavos);
  switch (fato.motivo) {
    case 'valor':
      return `O ${pedido} recebeu um pagamento de ${valor}, mas a cobrança era de ${reais(fato.cobradoCentavos)}. Por isso ele não foi dado como pago.`;
    case 'pedido_encerrado':
      return `O ${pedido} recebeu um pagamento de ${valor} depois de encerrado.`;
    case 'sem_saldo':
      return `O ${pedido} recebeu um pagamento de ${valor} depois de expirar, e não há estoque para reservar os produtos de novo.`;
  }
}

/** Mesmas orientações do painel (`lib/conciliacao.ts` e `lib/estornos.ts`). */
function textos(numero: number, fato: FatoAviso): Textos {
  const pedido = `pedido nº ${numero}`;
  const valor = reais(fato.valorCentavos);
  switch (fato.aviso) {
    case 'pedido_pago':
      return {
        titulo: 'Pedido pago',
        ocorrido: `O pagamento do ${pedido}, de ${valor}, foi confirmado.`,
        oQueFazer: 'Você já pode separar os produtos para o envio.',
      };
    case 'pagamento_divergente':
      return {
        titulo: 'Pagamento a devolver',
        ocorrido: textosDaDivergencia(pedido, fato),
        oQueFazer:
          'Confira o pedido antes de enviar os produtos. Só o dono da loja pode devolver o dinheiro ao comprador, na página do pedido.',
      };
    case 'contestacao_aberta':
      return {
        titulo: 'Pagamento contestado',
        ocorrido: `O comprador contestou no cartão a compra do ${pedido}, de ${valor}.`,
        oQueFazer:
          'Envie a defesa pela conta da loja no provedor de pagamento, dentro do prazo dele.',
      };
    case 'contestacao_encerrada':
      return fato.desfecho === 'ganha'
        ? {
            titulo: 'Contestação ganha',
            ocorrido: `A contestação do ${pedido} terminou a favor da loja, e o pagamento de ${valor} continua valendo.`,
            oQueFazer: 'Se os produtos ainda não foram enviados, confira o pedido antes de enviar.',
          }
        : {
            titulo: 'Contestação perdida',
            ocorrido: `A contestação do ${pedido} foi encerrada, e ${valor} voltaram ao comprador.`,
            oQueFazer: 'Se os produtos ainda não foram enviados, decida se ainda vai enviar.',
          };
    case 'estornado_fora':
      return {
        titulo: 'Pagamento estornado no provedor',
        ocorrido: `O pagamento do ${pedido}, de ${valor}, voltou ao comprador por fora do painel, na conta da loja no provedor.`,
        oQueFazer: fato.pedidoPago
          ? 'O pedido continua como pago: decida se ainda vai enviar.'
          : 'O pedido não está pago: não envie os produtos.',
      };
  }
}

/** Aviso da loja ao dono e ao gerente. Quem assina é a plataforma; a loja vai no assunto. */
export function avisoLojista(dados: DadosAvisoLojista): ConteudoEmail {
  const loja = umaLinha(dados.lojaNome) || 'Loja';
  const { titulo, ocorrido, oQueFazer } = textos(dados.numero, dados.fato);
  return montarMoldura({
    assunto: `${titulo}: nº ${dados.numero} na ${nomeNoCabecalho(dados.lojaNome)}`,
    marca: umaLinha(dados.plataforma),
    titulo,
    blocos: [
      { html: paragrafo(`Loja: ${loja}`), texto: `Loja: ${loja}` },
      { html: paragrafo(ocorrido), texto: ocorrido },
      {
        html: paragrafo(oQueFazer) + botao(dados.link, 'Abrir o pedido'),
        texto: `${oQueFazer}\n${dados.link}`,
      },
    ],
    rodape: [
      'Você recebe este aviso porque tem acesso de dono ou gerente a esta loja.',
      'Este e-mail não recebe respostas.',
    ],
  });
}
