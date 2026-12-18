import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as esperar } from 'node:timers/promises';
import { crc16Ccitt } from '../../src/modules/pagamentos/br-code.js';

/*
 * Servidor falso do Asaas para os testes (etapas 5, fatias 3b, 3c e 4a). Só o que o adaptador usa,
 * no formato da documentação oficial: webhooks (listar, criar e atualizar; até 10 por conta),
 * clientes, cobranças Pix e cartão (com a fatura `invoiceUrl`), remoção de cobrança e QR Pix. Cada
 * chave de API é uma conta separada (o estado de uma loja não aparece na outra), e chave
 * desconhecida dá 401. Alavancas: falhar com um status, atrasar além do timeout, devolver QR
 * inválido, trocar o host da fatura, recusar a remoção, contestar (chargeback, fatia 6a) e recusar o estorno (fatia 5a: o estorno
 * total por `POST /payments/{id}/refund`, que deixa a cobrança em REFUND_REQUESTED com um estorno
 * PENDING em `refunds`; `concluirEstorno` faz o Asaas terminá-lo). `eventoWebhook` monta o corpo de um evento como o Asaas envia.
 */

export interface ClienteFalso {
  id: string;
  name: string;
  cpfCnpj: string;
  email: string | null;
  notificationDisabled: boolean;
  deleted: boolean;
}

export interface CobrancaFalsa {
  id: string;
  customer: string;
  billingType: string;
  value: number;
  dueDate: string;
  externalReference: string | null;
  description: string | null;
  status: string;
  deleted: boolean;
  /** Fatura hospedada (página de pagamento), como o Asaas devolve em toda cobrança. */
  invoiceUrl: string;
  /** Dia da criação (AAAA-MM-DD, fuso de Brasília), como o Asaas devolve; filtro da listagem. */
  dateCreated: string;
  /** Estornos pedidos (fatia 5a), como na resposta do Asaas. */
  refunds: { status: string; value: number; description: string | null }[] | null;
}

/** Status em que o Asaas aceita estornar (dinheiro dentro). */
const ESTORNAVEL = new Set(['RECEIVED', 'CONFIRMED']);

/** Status em que o Asaas recusa apagar a cobrança (dinheiro entrou ou em análise). */
const SEM_REMOCAO = new Set([
  'RECEIVED',
  'CONFIRMED',
  'RECEIVED_IN_CASH',
  'AWAITING_RISK_ANALYSIS',
]);

/** Webhook cadastrado na conta; guarda o `authToken` (o Asaas nunca o devolve). */
export interface WebhookFalso {
  id: string;
  name: string;
  url: string;
  email: string | null;
  enabled: boolean;
  interrupted: boolean;
  authToken: string | null;
  sendType: string;
  events: string[];
}

export interface ContaFalsa {
  clientes: Map<string, ClienteFalso>;
  cobrancas: Map<string, CobrancaFalsa>;
  webhooks: Map<string, WebhookFalso>;
}

/** Corpo de um evento de webhook de cobrança, no formato da documentação (id com `&`). */
export function eventoWebhook(idPagamento: string, event = 'PAYMENT_RECEIVED') {
  return {
    id: `evt_${randomBytes(16).toString('hex')}&${Math.floor(Math.random() * 1e9)}`,
    event,
    dateCreated: '2026-12-17 16:45:03',
    payment: { object: 'payment', id: idPagamento, status: 'RECEIVED', value: 70 },
  };
}

/** O que o Asaas devolve do webhook: tudo menos o token, no lugar dele `hasAuthToken`. */
function webhookPublico({ authToken, ...resto }: WebhookFalso) {
  return { ...resto, apiVersion: 3, hasAuthToken: authToken !== null, penalizedRequestsCount: 0 };
}

const EVENTOS = /^[A-Z_]{1,64}$/;

export interface RequisicaoRecebida {
  metodo: string;
  caminho: string;
  consulta: Record<string, string>;
  chave: string | null;
  userAgent: string | null;
  corpo: unknown;
}

const tlv = (id: string, valor: string) => `${id}${String(valor.length).padStart(2, '0')}${valor}`;

/** BR Code Pix válido (com CRC), como o do Asaas. */
export function brCodeDeTeste(valor: number, txid: string): string {
  const conta = tlv('00', 'br.gov.bcb.pix') + tlv('01', 'b0e4a6c2-1f3d-4c5e-9a7b-8d6f2e1c0a9b');
  const semCrc =
    tlv('00', '01') +
    tlv('26', conta) +
    tlv('52', '0000') +
    tlv('53', '986') +
    tlv('54', valor.toFixed(2)) +
    tlv('58', 'BR') +
    tlv('59', 'LOJA DE TESTE') +
    tlv('60', 'SAO PAULO') +
    tlv('62', tlv('05', txid.replace(/[^A-Za-z0-9]/g, '').slice(0, 25))) +
    '6304';
  return semCrc + crc16Ccitt(semCrc);
}

const novoId = (prefixo: string) => `${prefixo}_${randomBytes(8).toString('hex')}`;

export class AsaasFalso {
  readonly contas = new Map<string, ContaFalsa>();
  readonly requisicoes: RequisicaoRecebida[] = [];
  private falhas: { status: number; vezes: number } | null = null;
  private atraso: { ms: number; vezes: number } | null = null;
  qrInvalido = false;
  /** Host da `invoiceUrl` das próximas cobranças (o do sandbox, por padrão). */
  hostFatura = 'sandbox.asaas.com';
  /** O próximo DELETE responde 400 mesmo com a cobrança pendente. */
  recusarRemocao = false;
  /** O comprador paga entre a consulta e o próximo DELETE (corrida da expiração). */
  pagarNaRemocao = false;
  /** O próximo estorno responde 400 (saldo insuficiente na conta, como no Pix). */
  recusarEstorno = false;
  /** O próximo estorno é feito, mas a resposta não chega (timeout depois de aceito). */
  perderRespostaDoEstorno = false;

  private constructor(
    private readonly servidor: Server,
    readonly url: string,
  ) {}

  static async iniciar(): Promise<AsaasFalso> {
    const servidor = createServer();
    await new Promise<void>((pronto) => servidor.listen(0, '127.0.0.1', pronto));
    const { port } = servidor.address() as AddressInfo;
    const instancia = new AsaasFalso(servidor, `http://127.0.0.1:${port}/v3`);
    servidor.on('request', (req: IncomingMessage, res: ServerResponse) => {
      void instancia.tratar(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    return instancia;
  }

  fechar(): Promise<void> {
    this.servidor.closeAllConnections();
    return new Promise((pronto) => this.servidor.close(() => pronto()));
  }

  /** Abre uma conta com uma chave de API nova (formato da doc, com 50+ caracteres). */
  novaConta(): string {
    const chave = `$aact_hmlg_${randomBytes(24).toString('hex')}`;
    this.contas.set(chave, { clientes: new Map(), cobrancas: new Map(), webhooks: new Map() });
    return chave;
  }

  conta(chave: string): ContaFalsa {
    const conta = this.contas.get(chave);
    if (!conta) throw new Error('Conta falsa inexistente.');
    return conta;
  }

  /** As próximas `vezes` requisições respondem com `status`. */
  falhar(status: number, vezes = 1): void {
    this.falhas = { status, vezes };
  }

  /** As próximas `vezes` requisições demoram `ms` antes de responder. */
  atrasar(ms: number, vezes = 1): void {
    this.atraso = { ms, vezes };
  }

  limparAlavancas(): void {
    this.falhas = null;
    this.atraso = null;
    this.qrInvalido = false;
    this.hostFatura = 'sandbox.asaas.com';
    this.recusarRemocao = false;
    this.pagarNaRemocao = false;
    this.recusarEstorno = false;
    this.perderRespostaDoEstorno = false;
  }

  /** O Asaas conclui o estorno pedido (status REFUNDED, estorno DONE). */
  concluirEstorno(chave: string, id: string): void {
    const cobranca = this.conta(chave).cobrancas.get(id)!;
    cobranca.status = 'REFUNDED';
    for (const estorno of cobranca.refunds ?? []) estorno.status = 'DONE';
  }

  /** Quantos estornos a cobrança recebeu. */
  estornos(chave: string, id: string): number {
    return this.conta(chave).cobrancas.get(id)?.refunds?.length ?? 0;
  }

  /** O comprador pagou (ou outro status do Asaas). */
  mudarStatus(chave: string, id: string, status: string): void {
    this.conta(chave).cobrancas.get(id)!.status = status;
  }

  /**
   * Cobrança posta direto na conta (fatia 6a): duplicata com a nossa chave, criada à mão ou em
   * outro dia. Devolve o id.
   */
  cobrancaDireta(
    chave: string,
    dados: Partial<Omit<CobrancaFalsa, 'id'>> & { value: number },
  ): string {
    const cobranca: CobrancaFalsa = {
      id: novoId('pay'),
      customer: novoId('cus'),
      billingType: 'PIX',
      dueDate: diaDe(new Date()),
      externalReference: null,
      description: null,
      status: 'PENDING',
      deleted: false,
      invoiceUrl: `https://${this.hostFatura}/i/${randomBytes(6).toString('hex')}`,
      dateCreated: diaDe(new Date()),
      refunds: null,
      ...dados,
    };
    this.conta(chave).cobrancas.set(cobranca.id, cobranca);
    return cobranca.id;
  }

  /** O comprador contesta a compra (chargeback, fatia 6a); depois `mudarStatus` dá o desfecho. */
  contestar(chave: string, id: string): void {
    this.mudarStatus(chave, id, 'CHARGEBACK_REQUESTED');
  }

  /** Muda o dia de criação (cobrança antiga, fora da janela da conciliação). */
  mudarDataCriacao(chave: string, id: string, dia: string): void {
    this.conta(chave).cobrancas.get(id)!.dateCreated = dia;
  }

  apagar(chave: string, id: string): void {
    this.conta(chave).cobrancas.get(id)!.deleted = true;
  }

  private async tratar(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://asaas.teste');
    const partes: Buffer[] = [];
    for await (const parte of req) partes.push(parte as Buffer);
    const texto = Buffer.concat(partes).toString('utf8');
    const chave = typeof req.headers.access_token === 'string' ? req.headers.access_token : null;
    this.requisicoes.push({
      metodo: req.method ?? 'GET',
      caminho: url.pathname,
      consulta: Object.fromEntries(url.searchParams),
      chave,
      userAgent: req.headers['user-agent'] ?? null,
      corpo: texto ? (JSON.parse(texto) as unknown) : null,
    });

    if (this.atraso && this.atraso.vezes > 0) {
      this.atraso.vezes--;
      await esperar(this.atraso.ms);
    }
    if (this.falhas && this.falhas.vezes > 0) {
      this.falhas.vezes--;
      return responder(res, this.falhas.status, {
        errors: [{ code: 'erro_simulado', description: 'Falha simulada pelo teste.' }],
      });
    }
    const conta = chave ? this.contas.get(chave) : undefined;
    if (!conta) {
      return responder(res, 401, {
        errors: [
          {
            code: 'invalid_access_token',
            description: 'A chave de API informada não pertence a este ambiente',
          },
        ],
      });
    }
    const corpo = (texto ? JSON.parse(texto) : {}) as Record<string, unknown>;
    const rota = `${req.method} ${url.pathname}`;
    const id = /^\/v3\/payments\/([^/]+)(\/pixQrCode)?$/.exec(url.pathname);
    const estorno = /^\/v3\/payments\/([^/]+)\/refund$/.exec(url.pathname);

    const webhookId = /^\/v3\/webhooks\/([^/]+)$/.exec(url.pathname);
    if (rota === 'GET /v3/webhooks') {
      const limite = Math.min(Number(url.searchParams.get('limit') ?? 10), 100);
      return responder(
        res,
        200,
        lista([...conta.webhooks.values()].slice(0, limite).map(webhookPublico)),
      );
    }
    if (rota === 'POST /v3/webhooks') {
      if (conta.webhooks.size >= 10) {
        return recusar(res, 'invalid_action', 'Limite de 10 webhooks atingido.');
      }
      const problema = problemaDoWebhook(corpo, true);
      if (problema) return recusar(res, 'invalid_object', problema);
      const webhook: WebhookFalso = {
        id: randomUUID(),
        name: corpo.name as string,
        url: corpo.url as string,
        email: typeof corpo.email === 'string' ? corpo.email : null,
        enabled: corpo.enabled as boolean,
        interrupted: corpo.interrupted as boolean,
        authToken: typeof corpo.authToken === 'string' ? corpo.authToken : null,
        sendType: corpo.sendType as string,
        events: corpo.events as string[],
      };
      conta.webhooks.set(webhook.id, webhook);
      return responder(res, 200, webhookPublico(webhook));
    }
    if (req.method === 'PUT' && webhookId) {
      const webhook = conta.webhooks.get(webhookId[1]!);
      if (!webhook) return responder(res, 404, {});
      const problema = problemaDoWebhook(corpo, false);
      if (problema) return recusar(res, 'invalid_object', problema);
      // Atualização parcial: o que não veio fica como estava.
      for (const campo of [
        'name',
        'url',
        'enabled',
        'interrupted',
        'authToken',
        'sendType',
        'events',
      ] as const) {
        if (corpo[campo] !== undefined)
          (webhook as unknown as Record<string, unknown>)[campo] = corpo[campo];
      }
      return responder(res, 200, webhookPublico(webhook));
    }
    if (rota === 'GET /v3/customers') {
      const cpf = url.searchParams.get('cpfCnpj');
      return responder(
        res,
        200,
        lista([...conta.clientes.values()].filter((c) => c.cpfCnpj === cpf)),
      );
    }
    if (rota === 'POST /v3/customers') {
      if (typeof corpo.name !== 'string' || typeof corpo.cpfCnpj !== 'string') {
        return recusar(res, 'invalid_object', `O CPF ${String(corpo.cpfCnpj)} é inválido.`);
      }
      const cliente: ClienteFalso = {
        id: novoId('cus'),
        name: corpo.name,
        cpfCnpj: corpo.cpfCnpj,
        email: typeof corpo.email === 'string' ? corpo.email : null,
        notificationDisabled: corpo.notificationDisabled === true,
        deleted: false,
      };
      conta.clientes.set(cliente.id, cliente);
      return responder(res, 200, { object: 'customer', ...cliente });
    }
    if (rota === 'GET /v3/payments') {
      const referencia = url.searchParams.get('externalReference');
      if (referencia !== null) {
        return responder(
          res,
          200,
          lista(
            [...conta.cobrancas.values()].filter(
              (c) => c.externalReference === referencia && !c.deleted,
            ),
          ),
        );
      }
      // Listagem da conciliação (fatia 6a): criadas desde o dia, sem as apagadas, em páginas.
      const desde = url.searchParams.get('dateCreated[ge]') ?? '0000-00-00';
      const offset = Math.max(Number(url.searchParams.get('offset') ?? 0), 0);
      const limite = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 10), 1), 100);
      const todas = [...conta.cobrancas.values()].filter(
        (c) => !c.deleted && c.dateCreated >= desde,
      );
      return responder(res, 200, {
        object: 'list',
        hasMore: offset + limite < todas.length,
        totalCount: todas.length,
        limit: limite,
        offset,
        data: todas.slice(offset, offset + limite),
      });
    }
    if (rota === 'POST /v3/payments') {
      const cliente = conta.clientes.get(String(corpo.customer));
      if (
        !cliente ||
        (corpo.billingType !== 'PIX' && corpo.billingType !== 'CREDIT_CARD') ||
        typeof corpo.value !== 'number' ||
        corpo.value <= 0
      ) {
        return recusar(res, 'invalid_customer', 'Cliente inválido ou não informado.');
      }
      if (typeof corpo.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(corpo.dueDate)) {
        return recusar(res, 'invalid_dueDate', 'Data de vencimento inválida.');
      }
      const cobranca: CobrancaFalsa = {
        id: novoId('pay'),
        customer: cliente.id,
        billingType: corpo.billingType,
        value: corpo.value,
        dueDate: corpo.dueDate,
        externalReference:
          typeof corpo.externalReference === 'string' ? corpo.externalReference : null,
        description: typeof corpo.description === 'string' ? corpo.description : null,
        status: 'PENDING',
        deleted: false,
        invoiceUrl: `https://${this.hostFatura}/i/${randomBytes(6).toString('hex')}`,
        dateCreated: diaDe(new Date()),
        refunds: null,
      };
      conta.cobrancas.set(cobranca.id, cobranca);
      return responder(res, 200, { object: 'payment', ...cobranca });
    }
    if (req.method === 'POST' && estorno) {
      const cobranca = conta.cobrancas.get(estorno[1]!);
      if (!cobranca || cobranca.deleted) return responder(res, 404, {});
      if (this.recusarEstorno || !ESTORNAVEL.has(cobranca.status)) {
        this.recusarEstorno = false;
        return recusar(res, 'invalid_action', 'Saldo insuficiente para estornar a cobrança.');
      }
      cobranca.status = 'REFUND_REQUESTED';
      cobranca.refunds = [
        ...(cobranca.refunds ?? []),
        {
          status: 'PENDING',
          value: typeof corpo.value === 'number' ? corpo.value : cobranca.value,
          description: typeof corpo.description === 'string' ? corpo.description : null,
        },
      ];
      if (this.perderRespostaDoEstorno) {
        this.perderRespostaDoEstorno = false;
        res.destroy();
        return;
      }
      return responder(res, 200, { object: 'payment', ...cobranca });
    }
    if (req.method === 'DELETE' && id && !id[2]) {
      const cobranca = conta.cobrancas.get(id[1]!);
      if (!cobranca || cobranca.deleted) return responder(res, 404, {});
      if (this.pagarNaRemocao) {
        this.pagarNaRemocao = false;
        cobranca.status = 'CONFIRMED';
      }
      if (this.recusarRemocao || SEM_REMOCAO.has(cobranca.status)) {
        this.recusarRemocao = false;
        return recusar(res, 'invalid_action', 'Não é possível remover esta cobrança.');
      }
      cobranca.deleted = true;
      return responder(res, 200, { deleted: true, id: cobranca.id });
    }
    if (req.method === 'GET' && id) {
      const cobranca = conta.cobrancas.get(id[1]!);
      if (!cobranca) return responder(res, 404, {});
      if (id[2]) {
        const payload = this.qrInvalido
          ? `${brCodeDeTeste(cobranca.value, cobranca.id).slice(0, -4)}0000`
          : brCodeDeTeste(cobranca.value, cobranca.id);
        return responder(res, 200, {
          encodedImage: 'iVBORw0KGgo=',
          payload,
          expirationDate: `${cobranca.dueDate} 23:59:59`,
        });
      }
      return responder(res, 200, { object: 'payment', ...cobranca });
    }
    return responder(res, 404, {});
  }
}

/** Validação do corpo de criação (todos os campos obrigatórios da doc, menos o e-mail) ou de atualização. */
function problemaDoWebhook(corpo: Record<string, unknown>, criacao: boolean): string | null {
  const exigir = (campo: string, ok: (v: unknown) => boolean) =>
    corpo[campo] === undefined
      ? criacao
        ? `${campo} obrigatório`
        : null
      : ok(corpo[campo])
        ? null
        : `${campo} inválido`;
  return (
    exigir('name', (v) => typeof v === 'string' && v.length > 0) ??
    exigir('url', (v) => typeof v === 'string' && /^https?:\/\//.test(v)) ??
    exigir('enabled', (v) => typeof v === 'boolean') ??
    exigir('interrupted', (v) => typeof v === 'boolean') ??
    exigir('sendType', (v) => v === 'SEQUENTIALLY' || v === 'NON_SEQUENTIALLY') ??
    exigir(
      'events',
      (v) =>
        Array.isArray(v) &&
        v.length > 0 &&
        v.every((e) => typeof e === 'string' && EVENTOS.test(e)),
    ) ??
    (corpo.authToken === undefined
      ? null
      : typeof corpo.authToken === 'string' &&
          corpo.authToken.length >= 32 &&
          corpo.authToken.length <= 255 &&
          !/\s/.test(corpo.authToken)
        ? null
        : 'authToken inválido')
  );
}

/** Dia no fuso de Brasília, como as datas do Asaas. */
function diaDe(instante: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instante);
}

function lista(itens: unknown[]) {
  return {
    object: 'list',
    hasMore: false,
    totalCount: itens.length,
    limit: 10,
    offset: 0,
    data: itens,
  };
}

/** 400 como o Asaas, com uma descrição que ecoa o dado recebido (o adaptador nunca a repassa). */
function recusar(res: ServerResponse, code: string, description: string): void {
  responder(res, 400, { errors: [{ code, description }] });
}

function responder(res: ServerResponse, status: number, corpo: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(corpo));
}
