import type { TipoAvisoLojista, TipoEmailPedido } from '../../infra/filas/filas.js';
import { ErroProvedorIntegracao } from '../integracoes/erro-provedor.js';

export const PROVEDOR_EMAIL = Symbol('PROVEDOR_EMAIL');

export type TipoEmail =
  | TipoEmailPedido
  | 'convite'
  | 'redefinir_senha'
  | 'senha_alterada'
  // Prefixo: `pedido_pago` já é o e-mail ao comprador.
  | `aviso_${TipoAvisoLojista}`;

export interface MensagemEmail {
  /** Repetir com a mesma chave não envia de novo. */
  chaveIdempotencia: string;
  /** Só para o log do provedor falso: não vai ao provedor real. */
  tipo: TipoEmail;
  /** Já no formato `"Nome" <endereço>` (ver remetenteDaLoja). */
  remetente: string;
  para: string;
  /** Contato da loja, só o endereço; null: o e-mail sai sem `Reply-To`. */
  responderPara: string | null;
  assunto: string;
  html: string;
  texto: string;
  /** Voltam no aviso de devolução ou reclamação (webhook). Só ids: letras, números, `_` e `-`. */
  etiquetas: Record<string, string>;
}

/** Provedor de e-mail da plataforma (não da loja). Trocar de provedor é escrever outro adaptador. */
export interface ProvedorEmail {
  readonly nome: string;
  /**
   * Envia uma mensagem. `idExterno` nulo: o provedor confirma que já a enviou, mas não diz o id.
   * Lança ErroProvedorEmail, nunca com o destinatário, a chave de API ou a resposta do provedor.
   */
  enviar(mensagem: MensagemEmail): Promise<{ idExterno: string | null }>;
}

export class ErroProvedorEmail extends ErroProvedorIntegracao {
  constructor(codigo: string, mensagem: string, repetivel: boolean) {
    super(codigo, mensagem, repetivel);
    this.name = 'ErroProvedorEmail';
  }
}
