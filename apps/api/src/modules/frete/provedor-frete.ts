import type { OpcaoFrete } from '@ecommerce/contratos';
import { ErroProvedorIntegracao } from '../integracoes/erro-provedor.js';

export interface ItemFrete {
  variacaoId: string;
  quantidade: number;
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
  /** Ao menos uma opção; a primeira é a usada pelo checkout rápido. */
  cotar(cep: string, itens: readonly ItemFrete[]): Promise<[OpcaoFrete, ...OpcaoFrete[]]>;
}

/** Erro normalizado de um provedor de frete (ver ErroProvedorIntegracao). */
export class ErroProvedorFrete extends ErroProvedorIntegracao {
  constructor(codigo: string, mensagem: string, repetivel: boolean) {
    super(codigo, mensagem, repetivel);
    this.name = 'ErroProvedorFrete';
  }
}
