/*
 * Interface comum dos provedores de pagamento (fatia 4a; skill novo-adaptador-integracao). Toda
 * chamada é a terceiro: quem usa chama fora de transação do banco, numa fila (timeout e repetições
 * ficam com ela), e confirma o estado real com consultarCobranca antes de mudar o pedido.
 */

/** Só Pix nesta fatia; o cartão espera o gateway real (tokenização no script do provedor). */
export type MetodoCobranca = 'pix';

/** Status normalizado de uma cobrança no provedor. */
export type StatusCobranca = 'pendente' | 'pago' | 'cancelado' | 'estornado';

/**
 * Comprador da cobrança (etapa 5, fatia 3a): o Asaas exige cliente com nome e CPF. Só o mínimo
 * (sem telefone nem endereço). Dado pessoal: nunca em log, evento, erro ou mensagem de exceção.
 */
export interface ClienteCobranca {
  nome: string;
  /** 11 dígitos, sem máscara (como no pedido). */
  cpf: string;
  email: string;
}

export interface NovaCobranca {
  /** Repetir a mesma chave devolve a mesma cobrança, nunca uma segunda. */
  chaveIdempotencia: string;
  valorCentavos: number;
  metodo: MetodoCobranca;
  expiraEm: Date;
  cliente: ClienteCobranca;
}

export interface CobrancaCriada {
  idExterno: string;
  status: StatusCobranca;
  /** Código Pix copia e cola (null para métodos sem código). */
  pixCopiaCola: string | null;
}

/** Estado real da cobrança no provedor, para conferir antes de confirmar um pedido. */
export interface CobrancaConsultada {
  idExterno: string;
  status: StatusCobranca;
  valorCentavos: number;
  /** Loja a que a cobrança pertence, segundo o provedor. */
  tenantId: string;
  /**
   * Chave de idempotência com que a cobrança foi criada (no Asaas, a `externalReference`). A
   * confirmação exige que seja a do pagamento: duas lojas do mesmo lojista podem usar a mesma conta.
   */
  chaveIdempotencia: string;
}

/** Evento de webhook já validado (assinatura) e normalizado. Nada nele é confiado sem consulta. */
export interface EventoWebhookPagamento {
  eventoExternoId: string;
  idExterno: string;
}

export interface EstornoPagamento {
  idExterno: string;
  valorCentavos: number;
  chaveIdempotencia: string;
}

export interface ProvedorPagamento {
  /** Nome gravado em pagamentos.provedor e em integracoes_loja.provedor. */
  readonly nome: string;
  /**
   * Confere as credenciais da loja no provedor (botão "Testar" do painel; etapa 5). Roda no worker,
   * fora de transação. Falha: ErroProvedorPagamento com o código normalizado.
   */
  testarConexao(): Promise<void>;
  criarCobranca(dados: NovaCobranca): Promise<CobrancaCriada>;
  /** null se o provedor não conhece a cobrança (na loja do contexto). */
  consultarCobranca(idExterno: string): Promise<CobrancaConsultada | null>;
  /**
   * Evento normalizado, ou null se a assinatura não confere (fatia 4b). `tenantId` é a loja do
   * caminho: o adaptador confere que o evento é dela (assinatura ou conta do provedor).
   */
  validarWebhook(
    cabecalhos: Readonly<Record<string, string | string[] | undefined>>,
    corpoBruto: Buffer,
    tenantId: string,
  ): EventoWebhookPagamento | null;
  /** Declarado para a interface; sem uso até a conciliação e o pagamento tardio. */
  estornar(dados: EstornoPagamento): Promise<void>;
}

/**
 * Erro normalizado de qualquer provedor. A mensagem é em português e nunca traz dado pessoal nem
 * resposta crua do provedor. `repetivel=false`: tentar de novo não muda nada (vai para a fila de
 * problemas).
 */
export class ErroProvedorPagamento extends Error {
  constructor(
    readonly codigo: string,
    mensagem: string,
    readonly repetivel: boolean,
  ) {
    super(mensagem);
    this.name = 'ErroProvedorPagamento';
  }
}
