import type { OpcaoFrete } from '@ecommerce/contratos';

export interface ItemFrete {
  variacaoId: string;
  quantidade: number;
}

/**
 * Cotação de frete. O adaptador real (Melhor Envio) é uma chamada a terceiro: quem usa cota fora
 * de transação do banco.
 */
export interface ProvedorFrete {
  /** Ao menos uma opção; a primeira é a usada pelo checkout rápido. */
  cotar(cep: string, itens: readonly ItemFrete[]): Promise<[OpcaoFrete, ...OpcaoFrete[]]>;
}

export const PROVEDOR_FRETE = Symbol('PROVEDOR_FRETE');
