import {
  acessoAssistidoIniciadoSchema,
  type IniciarAcessoAssistidoEntrada,
} from '@ecommerce/contratos';
import { api, ErroApi } from './api';

/** Loja e acesso vão no fragmento, que não chega a servidor nem a log. O id do acesso não é segredo. */
export function enderecoDoAcesso(painelUrl: string, lojaId: string, acessoId: string): string {
  const url = new URL('/acesso-assistido', painelUrl);
  url.hash = new URLSearchParams({ loja: lojaId, acesso: acessoId }).toString();
  return url.href;
}

/** Falha antes ou depois da API, com texto para a tela. */
const falha = (mensagem: string) => new ErroApi('rede', 0, undefined, mensagem);

/**
 * Inicia o acesso e abre o painel da loja em outra aba. Chamar direto do clique: a aba abre antes da
 * resposta (senão o navegador a bloqueia), sem ligação com esta página. Sem aba, não cria acesso.
 */
export async function abrirPainelDaLoja(
  lojaId: string,
  entrada: IniciarAcessoAssistidoEntrada,
): Promise<void> {
  const painelUrl = process.env.NEXT_PUBLIC_PAINEL_URL;
  if (!painelUrl) throw falha('NEXT_PUBLIC_PAINEL_URL não definida.');
  const aba = window.open('', '_blank');
  if (!aba) {
    throw falha('O navegador bloqueou a nova aba. Permita janelas deste site e tente de novo.');
  }
  try {
    aba.opener = null;
    const { id } = await api.requisitar(
      `/master/lojas/${lojaId}/acesso-assistido`,
      acessoAssistidoIniciadoSchema,
      { metodo: 'POST', corpo: entrada },
    );
    if (aba.closed) throw falha('A nova aba foi fechada antes de o painel abrir. Tente de novo.');
    aba.location.replace(enderecoDoAcesso(painelUrl, lojaId, id));
  } catch (erro) {
    aba.close();
    throw erro;
  }
}
