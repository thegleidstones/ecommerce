import type { OpcaoFrete } from '@ecommerce/contratos';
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
}

/** Erro normalizado de um provedor de frete (ver ErroProvedorIntegracao). */
export class ErroProvedorFrete extends ErroProvedorIntegracao {
  constructor(codigo: string, mensagem: string, repetivel: boolean) {
    super(codigo, mensagem, repetivel);
    this.name = 'ErroProvedorFrete';
  }
}
