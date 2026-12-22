import type { DocumentoEnvio, EnderecoEntrega, OpcaoFrete } from '@ecommerce/contratos';
import { ErroProvedorIntegracao } from '../integracoes/erro-provedor.js';
import type { VolumeFrete } from './frete-do-pedido.js';

/** Um item do carrinho para a cotação, com medidas e preço relidos do banco. */
export interface ItemCotacao {
  variacaoId: string;
  quantidade: number;
  /** null: a variação foi editada sem peso ou medida depois de publicada. */
  pesoG: number | null;
  alturaMm: number | null;
  larguraMm: number | null;
  comprimentoMm: number | null;
  /** Preço efetivo: o valor declarado (seguro) por unidade. */
  precoUnitarioCentavos: number;
}

export interface PedidoCotacao {
  /** CEP do remetente da loja; null se a loja não preencheu os dados de envio. */
  origemCep: string | null;
  destinoCep: string;
  itens: readonly ItemCotacao[];
}

/**
 * Uma opção cotada: a do contrato (o prazo ainda sem os dias para postar) com os volumes, que ficam
 * só na API (foto do pedido).
 */
export type OpcaoCotada = OpcaoFrete & { volumes: VolumeFrete[] };

/** Remetente (dados de envio da loja) ou destinatário (comprador) de uma etiqueta. */
export interface PessoaEtiqueta {
  nome: string;
  /** CPF (11 dígitos) ou CNPJ (14). */
  documento: string;
  telefone: string;
  email: string;
  endereco: EnderecoEntrega;
}

/**
 * Uma etiqueta (um volume) a pôr no carrinho do provedor (fatia 8d). Leva dado pessoal: só vai ao
 * provedor, nunca a log, evento ou erro.
 */
export interface DadosEtiqueta {
  servicoId: string;
  remetente: PessoaEtiqueta & { inscricaoEstadual: string | null };
  destinatario: PessoaEtiqueta;
  volume: VolumeFrete;
  /** Conteúdo do volume (declaração de conteúdo e DC-e). */
  produtos: { nome: string; quantidade: number; precoUnitarioCentavos: number }[];
  documento: DocumentoEnvio;
  /** Identifica a etiqueta no provedor (`<loja>:<envio>:<volume>`): o rastreio (8e) volta por ela. */
  marcador: string;
}

/** Estado real de uma etiqueta no provedor: a consulta antes de repetir qualquer passo. */
export interface SituacaoEtiqueta {
  pago: boolean;
  gerado: boolean;
  cancelado: boolean;
  /** A transportadora recebeu (vale também depois da entrega ou da tentativa frustrada). */
  postado: boolean;
  entregue: boolean;
  naoEntregue: boolean;
  rastreio: string | null;
  protocolo: string | null;
}

/**
 * Etiquetas no provedor (fatia 8d). Toda chamada é a terceiro, fora de transação. Falha:
 * ErroProvedorFrete (`saldo_insuficiente`, `cancelamento_recusado`, `credenciais_invalidas` ou
 * repetíveis: tempo, 5xx, 429).
 */
export interface OperacoesEtiqueta {
  /** Põe a etiqueta no carrinho (ainda sem pagar) e devolve o id dela no provedor. */
  colocarNoCarrinho(dados: DadosEtiqueta): Promise<string>;
  consultar(idExterno: string): Promise<SituacaoEtiqueta>;
  /** Paga com o saldo da carteira da loja no provedor. */
  comprar(idExterno: string): Promise<void>;
  gerar(idExterno: string): Promise<void>;
  /** URL de impressão (do host do provedor), pedida na hora e nunca guardada. */
  urlImpressao(idsExternos: readonly string[]): Promise<string>;
  /** false: o provedor respondeu sem cancelar. */
  cancelar(idExterno: string): Promise<boolean>;
}

/**
 * Provedor de frete da loja (decisão 0009). O adaptador real (Melhor Envio) é uma chamada a
 * terceiro: quem usa chama fora de transação do banco.
 */
export interface ProvedorFrete {
  /** Nome gravado em integracoes_loja.provedor. */
  readonly nome: string;
  /**
   * Confere as credenciais da loja no provedor (botão "Testar" do painel). Roda no worker, fora de
   * transação. Falha: ErroProvedorFrete com o código normalizado.
   */
  testarConexao(): Promise<void>;
  /**
   * Opções de entrega, em qualquer ordem. Lista vazia: nenhum serviço atende o CEP. Falha (fora do
   * ar, credencial, dados da loja incompletos): ErroProvedorFrete.
   */
  cotar(pedido: PedidoCotacao): Promise<OpcaoCotada[]>;
  /** Ausente: o provedor não gera etiqueta (o falso); a compra responde 409 `sem_etiqueta`. */
  readonly etiquetas?: OperacoesEtiqueta;
}

/** Erro normalizado de um provedor de frete (ver ErroProvedorIntegracao). */
export class ErroProvedorFrete extends ErroProvedorIntegracao {
  constructor(codigo: string, mensagem: string, repetivel: boolean) {
    super(codigo, mensagem, repetivel);
    this.name = 'ErroProvedorFrete';
  }
}
