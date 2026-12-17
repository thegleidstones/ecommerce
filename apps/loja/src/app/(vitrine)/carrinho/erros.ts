/** Avisos que as ações do carrinho mandam pela URL (?erro=). Lista fechada: nada do usuário. */
export const ERROS_CARRINHO = {
  escolha: 'Escolha as opções do produto antes de adicionar.',
  esgotado: 'Esta combinação está esgotada.',
  nao_adicionado: 'Não foi possível adicionar: o produto esgotou ou o carrinho está cheio.',
  indisponivel: 'Este produto não está mais disponível.',
  limite: 'Muitas alterações seguidas. Aguarde alguns minutos e tente de novo.',
  invalido: 'Não foi possível atualizar o carrinho.',
  sem_saldo: 'Parte dos itens esgotou antes de finalizar. Ajuste o carrinho e tente de novo.',
} as const;

export type ErroCarrinho = keyof typeof ERROS_CARRINHO;

/** Mensagem do aviso da URL, só se for um dos conhecidos. */
export function mensagemDoErro(valor: string | string[] | undefined): string | null {
  return typeof valor === 'string' && Object.hasOwn(ERROS_CARRINHO, valor)
    ? ERROS_CARRINHO[valor as ErroCarrinho]
    : null;
}
