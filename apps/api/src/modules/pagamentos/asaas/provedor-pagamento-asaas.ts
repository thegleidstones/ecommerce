import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { validarBrCode } from '../br-code.js';
import {
  type CobrancaConsultada,
  type CobrancaCriada,
  ErroProvedorPagamento,
  type EventoWebhookPagamento,
  type NovaCobranca,
  type ProvedorPagamento,
} from '../provedor-pagamento.js';
import type { ClienteAsaas, LogAsaas } from './cliente-asaas.js';
import { statusDoAsaas } from './status-asaas.js';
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
});
type CobrancaAsaas = z.infer<typeof cobrancaSchema>;

const clienteSchema = z.object({
  id: idAsaas,
  deleted: z.boolean().optional().default(false),
  notificationDisabled: z.boolean().optional().default(false),
});
const lista = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const qrPixSchema = z.object({ payload: z.string().min(1).max(512) });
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
const DESCRICAO = 'Pedido da loja virtual (Pix)';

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
   * antes de criar procura a cobrança da mesma chave. Cliente reaproveitado pelo CPF.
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
    // Como o falso: a mesma chave com outro valor é recusada, nunca reaproveitada.
    if (reaisParaCentavos(cobranca.value) !== dados.valorCentavos) {
      throw new ErroProvedorPagamento(
        'chave_reutilizada',
        'Chave de idempotência já usada com outro valor.',
        false,
      );
    }
    const qr = await this.cliente.get(`/payments/${cobranca.id}/pixQrCode`, qrPixSchema);
    if (!validarBrCode(qr.payload)) {
      throw new ErroProvedorPagamento('resposta_invalida', 'Código Pix inválido do Asaas.', true);
    }
    return {
      idExterno: cobranca.id,
      status: statusDoAsaas(cobranca.status, cobranca.deleted),
      pixCopiaCola: qr.payload,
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
    if (!cobranca || !cobranca.externalReference || !UUID.test(cobranca.externalReference)) {
      return null;
    }
    return {
      idExterno: cobranca.id,
      status: statusDoAsaas(cobranca.status, cobranca.deleted),
      valorCentavos: reaisParaCentavos(cobranca.value),
      tenantId: this.tenantId,
      chaveIdempotencia: cobranca.externalReference,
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

  estornar(): Promise<void> {
    return Promise.reject(
      new ErroProvedorPagamento('nao_suportado', 'Estorno ainda não suportado.', false),
    );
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
        billingType: 'PIX',
        value: centavosParaReais(dados.valorCentavos),
        dueDate: dataVencimento(dados.expiraEm),
        externalReference: dados.chaveIdempotencia,
        description: DESCRICAO,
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
