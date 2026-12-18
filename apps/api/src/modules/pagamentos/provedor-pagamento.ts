import type { MetodoPagamento } from '@ecommerce/contratos';

/*
 * Interface comum dos provedores de pagamento (fatia 4a; skill novo-adaptador-integracao). Toda
 * chamada é a terceiro: quem usa chama fora de transação do banco, numa fila (timeout e repetições
 * ficam com ela), e confirma o estado real com consultarCobranca antes de mudar o pedido.
 */

/**
 * Pix, ou cartão pela fatura hospedada do provedor (etapa 5, fatia 4a): o comprador paga na página
 * do provedor e nenhum dado de cartão passa pela plataforma.
 */
export type MetodoCobranca = MetodoPagamento;

/** Desfecho do cancelamento: idempotente (cancelar de novo, ou o que não existe, não é erro). */
export type DesfechoCancelamento = 'cancelada' | 'ja_paga' | 'inexistente';

/**
 * Status normalizado de uma cobrança no provedor. `estornado`: o dinheiro voltou ao comprador por
 * estorno. `contestado` (etapa 5, fatia 5a): chargeback em qualquer fase; não é estorno, porque a
 * contestação pode ser revertida a favor da loja (fica para a conciliação).
 */
export type StatusCobranca = 'pendente' | 'pago' | 'cancelado' | 'estornado' | 'contestado';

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
  /** Página do provedor para pagar com cartão (null no Pix e no falso). Https, host do provedor. */
  urlPagamento: string | null;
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
  /**
   * Há um estorno pedido e ainda não concluído no provedor (etapa 5, fatia 5a). Não muda o status:
   * a cobrança continua contando como paga até o provedor confirmar o estorno. `null`: o provedor
   * não disse (resposta sem a lista de estornos); quem decide algo pela ausência de estorno não age.
   */
  estornoEmAndamento: boolean | null;
}

/** Página da listagem de cobranças (conciliação diária; etapa 5, fatia 6a). */
export interface ConsultaListagemCobrancas {
  /** Só cobranças criadas a partir deste instante (o provedor pode arredondar para o dia). */
  criadasDesde: Date;
  offset: number;
  /** Até 100. */
  limite: number;
}

export interface PaginaCobrancas {
  /**
   * Só cobranças com a nossa chave (criadas pela plataforma): as criadas à mão na conta do provedor
   * ficam de fora. Mesmo formato e mapeamento de consultarCobranca.
   */
  cobrancas: CobrancaConsultada[];
  /** Há mais páginas depois desta. */
  temMais: boolean;
}

/** Evento de webhook já validado (assinatura) e normalizado. Nada nele é confiado sem consulta. */
export interface EventoWebhookPagamento {
  eventoExternoId: string;
  idExterno: string;
}

/** Estorno total de uma cobrança paga (etapa 5, fatia 5a). */
export interface EstornoPagamento {
  idExterno: string;
  /**
   * Chave com que a cobrança foi criada: o adaptador confere que a cobrança é a do pagamento (duas
   * lojas do mesmo lojista podem usar a mesma conta) antes de estornar.
   */
  chaveCobranca: string;
  /** Valor do pagamento, só para conferência e log: o estorno é sempre do total recebido. */
  valorCentavos: number;
  /** `estorno:<pagamentoId>`, para provedores com chave de idempotência no estorno. */
  chaveIdempotencia: string;
}

/**
 * Desfecho do pedido de estorno. `solicitado`: o provedor aceitou (ou já havia um em andamento) e
 * a confirmação vem pela consulta ou pelo webhook. `ja_estornado`: o dinheiro já voltou.
 */
export type DesfechoEstorno = 'solicitado' | 'ja_estornado';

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
   * Cancela a cobrança pendente (expiração do cartão: a fatura não pode ser paga depois que a
   * reserva vence). `ja_paga`: o dinheiro entrou e quem chama segue a confirmação. Erro sobe e a
   * fila repete.
   */
  cancelarCobranca(idExterno: string): Promise<DesfechoCancelamento>;
  /**
   * Evento normalizado, ou null se a assinatura não confere (fatia 4b). `tenantId` é a loja do
   * caminho: o adaptador confere que o evento é dela (assinatura ou conta do provedor).
   */
  validarWebhook(
    cabecalhos: Readonly<Record<string, string | string[] | undefined>>,
    corpoBruto: Buffer,
    tenantId: string,
  ): EventoWebhookPagamento | null;
  /**
   * Estorna o total de uma cobrança paga (etapa 5, fatia 5a). Idempotente: consulta antes e não pede
   * um segundo estorno se já houver um em andamento ou concluído. Não estornável (não paga, de outra
   * loja, recusada pelo provedor): ErroProvedorPagamento não repetível com o código normalizado.
   */
  estornar(dados: EstornoPagamento): Promise<DesfechoEstorno>;
  /**
   * Lista as cobranças da conta criadas desde uma data, em páginas (conciliação diária; etapa 5,
   * fatia 6a). Fora de transação, numa fila. Erro sobe e a fila repete.
   */
  listarCobrancas(consulta: ConsultaListagemCobrancas): Promise<PaginaCobrancas>;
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
