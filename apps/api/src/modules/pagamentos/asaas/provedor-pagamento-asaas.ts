import { createHash, timingSafeEqual } from 'node:crypto';
import { urlPagamentoSchema } from '@ecommerce/contratos';
import { z } from 'zod';
import { validarBrCode } from '../br-code.js';
import {
  type CobrancaConsultada,
  type CobrancaCriada,
  type DesfechoCancelamento,
  type DesfechoEstorno,
  ErroProvedorPagamento,
  type EstornoPagamento,
  type MetodoCobranca,
  type EventoWebhookPagamento,
  type ConsultaListagemCobrancas,
  type NovaCobranca,
  type PaginaCobrancas,
  type ProvedorPagamento,
} from '../provedor-pagamento.js';
import type { ClienteAsaas, LogAsaas } from './cliente-asaas.js';
import { estornoEmAndamentoAsaas, statusDoAsaas } from './status-asaas.js';
import { centavosParaReais, dataVencimento, reaisParaCentavos } from './valores.js';

/** Ids do Asaas (`pay_…`, `cus_…`): só o que pode entrar num caminho sem escapar. */
const idAsaas = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cobrancaSchema = z.object({
  id: idAsaas,
  status: z.string().max(64),
  value: z.number().nonnegative(),
  externalReference: z.string().max(200).nullish(),
  deleted: z.boolean().optional().default(false),
  /** PIX ou CREDIT_CARD (etapa 5, fatia 4a): a mesma chave com outra forma é recusada. */
  billingType: z.string().max(32).nullish(),
  /** Fatura hospedada (página de pagamento); conferida em urlFatura antes de usar. */
  invoiceUrl: z.string().max(2048).nullish(),
  /** Estornos pedidos (etapa 5, fatia 5a): só o status de cada um. */
  refunds: z
    .array(z.object({ status: z.string().max(64) }))
    .max(100)
    .nullish(),
});
type CobrancaAsaas = z.infer<typeof cobrancaSchema>;

const clienteSchema = z.object({
  id: idAsaas,
  deleted: z.boolean().optional().default(false),
  notificationDisabled: z.boolean().optional().default(false),
});
const lista = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
/** Página da listagem (`GET /payments`): `hasMore` diz se há mais depois desta. */
const paginaSchema = z.object({ data: z.array(cobrancaSchema).max(100), hasMore: z.boolean() });

/** Itens por página na listagem (o máximo do Asaas). */
export const LIMITE_PAGINA_ASAAS = 100;

/** Dia (AAAA-MM-DD) no fuso do Asaas (o de Brasília), para os filtros de data da listagem. */
export function diaAsaas(instante: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instante);
}
const qrPixSchema = z.object({ payload: z.string().min(1).max(512) });
const remocaoSchema = z.object({ deleted: z.boolean().optional() });

/** Forma de cobrança no Asaas (`billingType`) de cada método da plataforma. */
const BILLING_TYPE: Record<MetodoCobranca, string> = { pix: 'PIX', cartao: 'CREDIT_CARD' };
const webhookSchema = z.object({ id: idAsaas, url: z.string().max(2048).nullish() });

/**
 * Corpo do evento de webhook do Asaas (docs.asaas.com, "Receba eventos do Asaas"): `id` (`evt_…`,
 * que pode trazer `&`), `event` e o objeto relacionado, aqui `payment`. Só o necessário: nada do
 * corpo é confiado, a confirmação consulta a cobrança no Asaas.
 */
const eventoWebhookSchema = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9_&-]{1,150}$/),
  event: z.string().regex(/^[A-Z_]{1,64}$/),
  payment: z.object({ id: idAsaas }),
});

/** Cabeçalho com o token que o Asaas manda em cada webhook (o `authToken` cadastrado). */
const CABECALHO_TOKEN = 'asaas-access-token';

/** Nome do webhook na conta do lojista (aparece no painel do Asaas). */
const NOME_WEBHOOK = 'Loja virtual: pagamentos';

/** Eventos de cobrança que disparam a consulta (pago, confirmado, estornado, apagado, contestado). */
export const EVENTOS_WEBHOOK_ASAAS = [
  'PAYMENT_RECEIVED',
  'PAYMENT_CONFIRMED',
  'PAYMENT_REFUNDED',
  'PAYMENT_DELETED',
  'PAYMENT_CHARGEBACK_REQUESTED',
] as const;

/** Webhooks por conta no Asaas (main e subcontas). */
export const MAX_WEBHOOKS_ASAAS = 10;

/** Webhook da integração: a URL com a loja e o token que o Asaas manda de volta. */
export interface WebhookAsaas {
  /** `${API_URL_PUBLICA}/webhooks/pagamentos/asaas/${loja}`; null sem API_URL_PUBLICA. */
  url: string | null;
  token: string;
}

const resumo = (valor: string) => createHash('sha256').update(valor, 'utf8').digest();

/** Descrição da cobrança no Asaas: nada de dado pessoal (o extrato do lojista e do comprador a mostra). */
const DESCRICAO: Record<MetodoCobranca, string> = {
  pix: 'Pedido da loja virtual (Pix)',
  cartao: 'Pedido da loja virtual (cartão)',
};

/** Motivo do estorno no Asaas: fixo, sem dado pessoal (aparece no extrato do lojista). */
const DESCRICAO_ESTORNO = 'Devolução de pagamento sem pedido (loja virtual)';

/**
 * Página de pagamento do Asaas, ou null: https, sem usuário nem porta, host na lista
 * (ASAAS_HOSTS_FATURA) e no formato do contrato. A loja manda o comprador para lá: nunca para um
 * endereço que não seja do Asaas, mesmo que a resposta venha adulterada.
 */
export function urlFatura(
  valor: string | null | undefined,
  hosts: ReadonlySet<string>,
): string | null {
  if (!valor || !urlPagamentoSchema.safeParse(valor).success) return null;
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  // A forma canônica (B2 da revisão da 4a): o texto guardado é o mesmo que foi validado.
  return hosts.has(url.hostname) && url.href.length <= 500 ? url.href : null;
}

/**
 * Adaptador do Asaas (etapa 5, fatia 3b; docs/integracoes/asaas.md). Uma instância por integração:
 * a conta é do lojista, e a chave de API (no ClienteAsaas) é a dele. Chama a API fora de transação,
 * numa fila (timeout no cliente, repetição com a fila). O teste de conexão cria ou atualiza o
 * webhook da loja na conta (fatia 3c); a confirmação sempre consulta a cobrança antes de mudar o
 * pedido (pelo webhook ou pela expiração).
 */
export class ProvedorPagamentoAsaas implements ProvedorPagamento {
  readonly nome = 'asaas';

  constructor(
    /** Loja da integração: a dona da conta no Asaas. */
    private readonly tenantId: string,
    private readonly cliente: ClienteAsaas,
    private readonly webhook: WebhookAsaas,
    /** Hosts aceitos na `invoiceUrl` (ASAAS_HOSTS_FATURA). */
    private readonly hostsFatura: ReadonlySet<string>,
    /** Motivo de webhook recusado (`token` ou `corpo`, e os nomes dos campos); nunca valores. */
    private readonly log?: LogAsaas,
  ) {}

  /**
   * Confere a chave e cria ou atualiza o webhook da loja (fatia 3c). Sem URL pública (fora de
   * produção, sem API_URL_PUBLICA), só a chamada leve e autenticada. Com ela, o webhook com a URL da
   * loja é sempre atualizado: cada conexão gera um token novo, e `interrupted: false` reativa uma
   * fila que o Asaas pausou. Sem e-mail (decisão de 17/12/2026; docs/integracoes/asaas.md).
   */
  async testarConexao(): Promise<void> {
    const { url } = this.webhook;
    if (url === null) {
      await this.cliente.get('/webhooks', lista(z.unknown()), { consulta: { limit: '1' } });
      return;
    }
    const { data } = await this.cliente.get('/webhooks', lista(webhookSchema), {
      consulta: { limit: '100' },
    });
    const existente = data.find((w) => w.url === url);
    const corpo = {
      name: NOME_WEBHOOK,
      url,
      enabled: true,
      interrupted: false,
      authToken: this.webhook.token,
      sendType: 'SEQUENTIALLY',
      events: EVENTOS_WEBHOOK_ASAAS,
    };
    if (existente) {
      await this.cliente.put(`/webhooks/${existente.id}`, corpo, webhookSchema);
      return;
    }
    if (data.length >= MAX_WEBHOOKS_ASAAS) {
      throw new ErroProvedorPagamento(
        'webhooks_esgotados',
        'A conta do Asaas já tem o máximo de webhooks.',
        false,
      );
    }
    await this.cliente.post('/webhooks', corpo, webhookSchema);
  }

  /**
   * Idempotente pela chave (`externalReference`): o Asaas não tem cabeçalho de idempotência, então
   * antes de criar procura a cobrança da mesma chave. Cliente reaproveitado pelo CPF. Pix: o código
   * copia e cola (BR Code). Cartão (etapa 5, fatia 4a): a fatura hospedada (`invoiceUrl`), onde o
   * comprador digita o cartão no Asaas; à vista, sem parcelamento.
   */
  async criarCobranca(dados: NovaCobranca): Promise<CobrancaCriada> {
    if (!Number.isSafeInteger(dados.valorCentavos) || dados.valorCentavos <= 0) {
      throw new ErroProvedorPagamento('valor_invalido', 'Valor da cobrança inválido.', false);
    }
    if (!UUID.test(dados.chaveIdempotencia)) {
      throw new ErroProvedorPagamento('chave_invalida', 'Chave de idempotência inválida.', false);
    }
    const cobranca =
      (await this.cobrancaDaChave(dados.chaveIdempotencia)) ?? (await this.novaCobranca(dados));
    // Como o falso: a mesma chave com outro valor (ou outra forma) é recusada, nunca reaproveitada.
    if (
      reaisParaCentavos(cobranca.value) !== dados.valorCentavos ||
      (cobranca.billingType && cobranca.billingType !== BILLING_TYPE[dados.metodo])
    ) {
      throw new ErroProvedorPagamento(
        'chave_reutilizada',
        'Chave de idempotência já usada com outro valor.',
        false,
      );
    }
    if (dados.metodo === 'cartao') {
      const urlPagamento = urlFatura(cobranca.invoiceUrl, this.hostsFatura);
      if (!urlPagamento) {
        this.log?.warn({ motivo: 'fatura' }, 'página de pagamento do Asaas fora do esperado');
        throw new ErroProvedorPagamento('resposta_invalida', 'Fatura inválida do Asaas.', true);
      }
      return {
        idExterno: cobranca.id,
        status: statusDoAsaas(cobranca.status, cobranca.deleted),
        pixCopiaCola: null,
        urlPagamento,
      };
    }
    const qr = await this.cliente.get(`/payments/${cobranca.id}/pixQrCode`, qrPixSchema);
    if (!validarBrCode(qr.payload)) {
      throw new ErroProvedorPagamento('resposta_invalida', 'Código Pix inválido do Asaas.', true);
    }
    return {
      idExterno: cobranca.id,
      status: statusDoAsaas(cobranca.status, cobranca.deleted),
      pixCopiaCola: qr.payload,
      urlPagamento: null,
    };
  }

  /**
   * null se o Asaas não conhece a cobrança nesta conta. A loja é a da integração, e só se a
   * referência for uma chave de cobrança nossa (UUID): cobrança criada à mão no Asaas não conta.
   */
  async consultarCobranca(idExterno: string): Promise<CobrancaConsultada | null> {
    if (!idAsaas.safeParse(idExterno).success) return null;
    const cobranca = await this.cliente.get(`/payments/${idExterno}`, cobrancaSchema, {
      aceita404: true,
    });
    return cobranca ? this.paraConsultada(cobranca) : null;
  }

  /**
   * Cobranças da conta criadas desde o dia de `criadasDesde` (no fuso do Asaas), em páginas de até
   * 100 (`GET /payments?dateCreated[ge]=…&offset=…&limit=…`; etapa 5, fatia 6a). As sem
   * referência UUID (criadas à mão no Asaas) ficam de fora. A conta é a desta integração: duas
   * lojas na mesma conta recebem as cobranças uma da outra, e quem compara confere a chave na loja.
   */
  async listarCobrancas(consulta: ConsultaListagemCobrancas): Promise<PaginaCobrancas> {
    const limite = Math.min(Math.max(Math.trunc(consulta.limite), 1), LIMITE_PAGINA_ASAAS);
    const offset = Math.max(Math.trunc(consulta.offset), 0);
    const pagina = await this.cliente.get('/payments', paginaSchema, {
      consulta: {
        'dateCreated[ge]': diaAsaas(consulta.criadasDesde),
        offset: String(offset),
        limit: String(limite),
      },
    });
    const cobrancas: CobrancaConsultada[] = [];
    for (const cobranca of pagina.data) {
      const consultada = this.paraConsultada(cobranca);
      if (consultada) cobrancas.push(consultada);
    }
    return { cobrancas, temMais: pagina.hasMore && pagina.data.length > 0 };
  }

  /** Só cobrança com referência UUID (chave nossa); a loja é a da integração. */
  private paraConsultada(cobranca: CobrancaAsaas): CobrancaConsultada | null {
    if (!cobranca.externalReference || !UUID.test(cobranca.externalReference)) return null;
    return {
      idExterno: cobranca.id,
      status: statusDoAsaas(cobranca.status, cobranca.deleted),
      valorCentavos: reaisParaCentavos(cobranca.value),
      tenantId: this.tenantId,
      chaveIdempotencia: cobranca.externalReference,
      estornoEmAndamento: estornoEmAndamentoAsaas(cobranca.status, cobranca.refunds),
    };
  }

  /**
   * Fatia 3c: o token `asaas-access-token` tem de ser o desta integração (comparado em tempo
   * constante, pelos resumos: o tamanho não vaza) e o corpo, um evento de cobrança. A loja do
   * caminho já escolheu a integração, e o token é dela. Qualquer evento com `payment.id` é aceito:
   * a confirmação consulta a cobrança e confere a chave (duas lojas na mesma conta recebem os
   * eventos uma da outra, e nada se confirma na loja errada).
   */
  validarWebhook(
    cabecalhos: Readonly<Record<string, string | string[] | undefined>>,
    corpoBruto: Buffer,
  ): EventoWebhookPagamento | null {
    const recebido = cabecalhos[CABECALHO_TOKEN];
    if (
      typeof recebido !== 'string' ||
      recebido.length === 0 ||
      recebido.length > 1024 ||
      !timingSafeEqual(resumo(recebido), resumo(this.webhook.token))
    ) {
      this.log?.warn({ motivo: 'token' }, 'webhook do Asaas recusado');
      return null;
    }
    let json: unknown;
    try {
      json = JSON.parse(corpoBruto.toString('utf8'));
    } catch {
      this.log?.warn({ motivo: 'corpo' }, 'webhook do Asaas recusado');
      return null;
    }
    const evento = eventoWebhookSchema.safeParse(json);
    if (!evento.success) {
      // Só os caminhos dos campos: um id de evento num formato novo do Asaas aparece aqui.
      const campos = evento.error.issues.slice(0, 5).map((p) => p.path.join('.'));
      this.log?.warn({ motivo: 'corpo', campos }, 'webhook do Asaas recusado');
      return null;
    }
    return { eventoExternoId: evento.data.id, idExterno: evento.data.payment.id };
  }

  /**
   * Apaga a cobrança no Asaas (`DELETE /payments/{id}`; etapa 5, fatia 4a): a fatura deixa de
   * aceitar pagamento. 404 ou recusado (400: paga, em análise de risco): consulta de novo e decide
   * pelo estado real (desconhecida ou que não é nossa: `inexistente`; já apagada: `cancelada`);
   * ainda pendente, o erro sobe e a fila repete.
   */
  async cancelarCobranca(idExterno: string): Promise<DesfechoCancelamento> {
    if (!idAsaas.safeParse(idExterno).success) return 'inexistente';
    try {
      const removida = await this.cliente.delete(`/payments/${idExterno}`, remocaoSchema);
      // Só conta como cancelada com a confirmação do Asaas; 404 ou outra resposta: a consulta
      // decide (B1; já apagada é `cancelada`, desconhecida é `inexistente`).
      if (removida?.deleted === true) return 'cancelada';
    } catch (erro) {
      if (!(erro instanceof ErroProvedorPagamento) || erro.codigo !== 'requisicao_recusada') {
        throw erro;
      }
    }
    const consultada = await this.consultarCobranca(idExterno);
    if (!consultada) return 'inexistente';
    if (consultada.status === 'pago') return 'ja_paga';
    if (consultada.status === 'cancelado' || consultada.status === 'estornado') return 'cancelada';
    throw new ErroProvedorPagamento(
      'cancelamento_recusado',
      'O Asaas recusou cancelar a cobrança pendente.',
      true,
    );
  }

  /**
   * Estorno total (`POST /payments/{id}/refund` sem `value`; etapa 5, fatia 5a). O Asaas não tem
   * chave de idempotência no estorno, então antes consulta a cobrança: já estornada devolve
   * `ja_estornado`; com estorno em andamento, `solicitado` sem pedir outro. Só estorna cobrança
   * paga e da chave do pagamento. 400 (saldo insuficiente no Pix, prazo vencido, cobrança que não
   * aceita estorno): consulta de novo e, sem estorno nenhum, falha com `estorno_recusado` (não
   * repetível: o dono decide tentar de novo). Timeout ou 5xx sobem como repetíveis, e a próxima
   * tentativa consulta antes de pedir de novo.
   */
  async estornar(dados: EstornoPagamento): Promise<DesfechoEstorno> {
    const antes = await this.situacaoDoEstorno(dados);
    if (antes) return antes;
    try {
      await this.cliente.post(
        `/payments/${dados.idExterno}/refund`,
        { description: DESCRICAO_ESTORNO },
        cobrancaSchema,
      );
    } catch (erro) {
      if (!(erro instanceof ErroProvedorPagamento) || erro.codigo !== 'requisicao_recusada') {
        throw erro;
      }
      const depois = await this.situacaoDoEstorno(dados);
      if (depois) return depois;
      throw new ErroProvedorPagamento(
        'estorno_recusado',
        'O Asaas recusou o estorno (saldo insuficiente ou prazo vencido).',
        false,
      );
    }
    return 'solicitado';
  }

  /**
   * Estado do estorno no Asaas antes de pedir um: `ja_estornado`, `solicitado` (em andamento) ou
   * null (paga, sem estorno: pode pedir). Desconhecida, de outra chave ou não paga: erro não
   * repetível.
   */
  private async situacaoDoEstorno(dados: EstornoPagamento): Promise<DesfechoEstorno | null> {
    const consultada = await this.consultarCobranca(dados.idExterno);
    if (!consultada || consultada.chaveIdempotencia !== dados.chaveCobranca) {
      throw new ErroProvedorPagamento(
        'cobranca_inexistente',
        'Cobrança não encontrada no Asaas.',
        false,
      );
    }
    if (consultada.status === 'estornado') return 'ja_estornado';
    if (consultada.estornoEmAndamento) return 'solicitado';
    if (consultada.estornoEmAndamento === null) {
      // Resposta sem a lista de estornos: segue (a cobrança paga sem REFUND_* no status), mas fica
      // no log para conferir o formato do Asaas (docs/integracoes/asaas.md).
      this.log?.warn({ motivo: 'refunds_ausente' }, 'cobrança do Asaas sem a lista de estornos');
    }
    if (consultada.status !== 'pago') {
      throw new ErroProvedorPagamento(
        'nao_estornavel',
        'A cobrança não está paga no Asaas.',
        false,
      );
    }
    return null;
  }

  /** A cobrança viva com a chave, se uma tentativa anterior já a criou. */
  private async cobrancaDaChave(chave: string): Promise<CobrancaAsaas | null> {
    const { data } = await this.cliente.get('/payments', lista(cobrancaSchema), {
      consulta: { externalReference: chave },
    });
    return data.find((c) => !c.deleted && c.externalReference === chave) ?? null;
  }

  private async novaCobranca(dados: NovaCobranca): Promise<CobrancaAsaas> {
    const cliente = await this.clienteDoComprador(dados);
    return this.cliente.post(
      '/payments',
      {
        customer: cliente,
        billingType: BILLING_TYPE[dados.metodo],
        value: centavosParaReais(dados.valorCentavos),
        dueDate: dataVencimento(dados.expiraEm),
        externalReference: dados.chaveIdempotencia,
        description: DESCRICAO[dados.metodo],
      },
      cobrancaSchema,
    );
  }

  /**
   * Id do cliente no Asaas: o primeiro com o CPF, não apagado e sem notificações, ou um novo.
   * Cliente com notificações ligadas (criado à mão pelo lojista) não é reaproveitado: o Asaas
   * mandaria e-mail ou SMS ao comprador, até de cobrança vencida de pedido expirado. Só nome e CPF
   * (o mínimo que o Asaas exige; sem notificações, o e-mail não serve para nada lá).
   */
  private async clienteDoComprador({ cliente }: NovaCobranca): Promise<string> {
    const { data } = await this.cliente.get('/customers', lista(clienteSchema), {
      consulta: { cpfCnpj: cliente.cpf },
    });
    const existente = data.find((c) => !c.deleted && c.notificationDisabled);
    if (existente) return existente.id;
    const novo = await this.cliente.post(
      '/customers',
      { name: cliente.nome, cpfCnpj: cliente.cpf, notificationDisabled: true },
      clienteSchema,
    );
    return novo.id;
  }
}
