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

/** O que aconteceu com um pedido. `valorCentavos` é o que o comprador pagou. */
export type FatoPedido =
  | { aviso: 'pedido_pago' | 'contestacao_aberta' | 'estorno_falhou'; valorCentavos: number }
  | { aviso: 'etiqueta_falhou' | 'nao_entregue' }
  | {
      aviso: 'pagamento_divergente';
      motivo: MotivoDivergencia;
      cobradoCentavos: number;
      valorCentavos: number;
    }
  | { aviso: 'contestacao_encerrada'; desfecho: 'ganha' | 'perdida'; valorCentavos: number }
  | { aviso: 'estornado_fora'; valorCentavos: number; pedidoPago: boolean };

type AvisoDaLoja = 'frete_desconectado' | 'loja_suspensa' | 'loja_reativada';

/** O fato e o número do pedido; null no aviso que é da loja, não de um pedido. */
export type FatoAviso =
  { numero: number; fato: FatoPedido } | { numero: null; fato: { aviso: AvisoDaLoja } };

/** Nada do comprador: nem nome, contato ou endereço. */
export type DadosAvisoLojista = FatoAviso & {
  plataforma: string;
  lojaNome: string;
  /** Página do painel em que se resolve: o pedido, as integrações ou a lista de pedidos. */
  link: string;
};

interface Textos {
  titulo: string;
  ocorrido: string;
  /** O mesmo para dono e gerente: quando só o dono resolve, o texto diz isso. */
  oQueFazer: string;
}

function textosDaDivergencia(
  pedido: string,
  fato: Extract<FatoPedido, { aviso: 'pagamento_divergente' }>,
): string {
  const valor = reais(fato.valorCentavos);
  switch (fato.motivo) {
    case 'valor':
      return `O ${pedido} recebeu um pagamento de ${valor}, mas a cobrança era de ${reais(fato.cobradoCentavos)}. Por isso ele não foi dado como pago.`;
    case 'pedido_encerrado':
      return `O ${pedido} recebeu um pagamento de ${valor} depois de encerrado.`;
    case 'sem_saldo':
      return `O ${pedido} recebeu um pagamento de ${valor} depois de expirar, e não há estoque para reservar os produtos de novo.`;
    // Quem cancela é a própria loja: hoje nenhum evento leva a este aviso (etapa 5, fatia 9a).
    case 'pedido_cancelado':
      return `O ${pedido} foi cancelado pela loja depois de pago, com ${valor} a devolver.`;
  }
}

const RECEBE_DONO_OU_GERENTE =
  'Você recebe este aviso porque tem acesso de dono ou gerente a esta loja.';
const RECEBE_DONO = 'Você recebe este aviso porque é dono desta loja.';

/** Avisos da loja, sem pedido. `botao` null: não há página do painel que resolva. */
const AVISOS_DA_LOJA: Record<AvisoDaLoja, Textos & { botao: string | null; porQue: string }> = {
  frete_desconectado: {
    titulo: 'Melhor Envio desconectado',
    ocorrido:
      'O Melhor Envio não renovou a autorização da loja. Sem uma autorização válida, a loja não calcula o frete por ele nem compra etiquetas.',
    oQueFazer:
      'Só o dono da loja pode resolver, em Integrações: conecte de novo, teste a conexão e ative o frete.',
    botao: 'Abrir as integrações',
    porQue: RECEBE_DONO_OU_GERENTE,
  },
  // Sem o motivo: ele fica só com a equipe (decisão 0011).
  loja_suspensa: {
    titulo: 'Loja suspensa',
    ocorrido:
      'A loja foi suspensa. O site e o painel estão fechados, mas os pagamentos já feitos continuam sendo confirmados.',
    oQueFazer: 'Para saber mais e reativar a loja, fale com a equipe da plataforma.',
    botao: null,
    porQue: RECEBE_DONO,
  },
  loja_reativada: {
    titulo: 'Loja reativada',
    ocorrido: 'A loja foi reativada. O site e o painel estão abertos de novo.',
    oQueFazer: 'Confira no painel os pedidos pagos durante a suspensão.',
    botao: 'Abrir os pedidos',
    porQue: RECEBE_DONO,
  },
};

/** Mesmas orientações do painel (`lib/conciliacao.ts`, `lib/estornos.ts` e `lib/envios.ts`). */
function textosDoPedido(numero: number, fato: FatoPedido): Textos {
  const pedido = `pedido nº ${numero}`;
  const valor = 'valorCentavos' in fato ? reais(fato.valorCentavos) : '';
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
    case 'estorno_falhou':
      return {
        titulo: 'Devolução não concluída',
        ocorrido: `A devolução de ${valor} ao comprador do ${pedido} não foi concluída.`,
        oQueFazer:
          'Veja o motivo na página do pedido. Só o dono da loja pode tentar a devolução de novo.',
      };
    case 'etiqueta_falhou':
      return {
        titulo: 'Etiqueta com falha',
        ocorrido: `O envio do ${pedido} tem uma etiqueta com falha.`,
        oQueFazer: 'Veja na página do pedido o motivo e o que fazer.',
      };
    case 'nao_entregue':
      return {
        titulo: 'Pedido não entregue',
        ocorrido: `A transportadora informou que não conseguiu entregar o ${pedido}.`,
        oQueFazer:
          'Veja o rastreio na página do pedido e combine com a transportadora e o comprador o que fazer.',
      };
  }
}

/** Aviso da loja ao dono e, na maioria, ao gerente. Quem assina é a plataforma; a loja vai no assunto. */
export function avisoLojista(dados: DadosAvisoLojista): ConteudoEmail {
  const loja = umaLinha(dados.lojaNome) || 'Loja';
  const {
    titulo,
    ocorrido,
    oQueFazer,
    botao: rotulo,
    porQue,
  } = dados.numero === null
    ? AVISOS_DA_LOJA[dados.fato.aviso]
    : {
        ...textosDoPedido(dados.numero, dados.fato),
        botao: 'Abrir o pedido',
        porQue: RECEBE_DONO_OU_GERENTE,
      };
  const doPedido = dados.numero === null ? '' : `: nº ${dados.numero}`;
  return montarMoldura({
    assunto: `${titulo}${doPedido} na ${nomeNoCabecalho(dados.lojaNome)}`,
    marca: umaLinha(dados.plataforma),
    titulo,
    blocos: [
      { html: paragrafo(`Loja: ${loja}`), texto: `Loja: ${loja}` },
      { html: paragrafo(ocorrido), texto: ocorrido },
      {
        html: paragrafo(oQueFazer) + (rotulo ? botao(dados.link, rotulo) : ''),
        texto: rotulo ? `${oQueFazer}\n${dados.link}` : oQueFazer,
      },
    ],
    rodape: [porQue, 'Este e-mail não recebe respostas.'],
  });
}
