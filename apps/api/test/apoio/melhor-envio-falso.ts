import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * Servidor falso do Melhor Envio para os testes (etapa 5, fatias 8a, 8c e 8d), no formato da
 * documentação: /oauth/token (código e renovação, com rotação do refresh token), a cotação e as
 * etiquetas (carrinho, compra, geração, impressão, cancelamento e consulta).
 * Alavancas: próxima resposta do /oauth/token, uma pausa antes de responder, o modo da cotação
 * (resposta configurável, demora além do timeout, 5xx, 429 ou 401) e, nas etiquetas, resposta
 * perdida (o provedor faz e responde 502), saldo insuficiente, cancelamento recusado e 429.
 * Para a demonstração local (fatia 8d-b; `test/apoio/demonstracao-melhor-envio.ts`), também a
 * tela de autorização (GET /oauth/authorize, que autoriza sem perguntar) e a página de impressão.
 */
export const APLICATIVO_FALSO = { clientId: '4321', clientSecret: 'segredo-do-aplicativo-e2e' };

/** Serviços de exemplo: o mais barato no meio, um com erro e o preço em texto e em número. */
export const SERVICOS_FALSOS = [
  {
    id: 1,
    name: 'PAC',
    custom_price: '37.79',
    custom_delivery_time: 6,
    company: { id: 1, name: 'Correios' },
    packages: [
      {
        dimensions: { height: 4, width: 28, length: 35 },
        weight: '0.45',
        insurance_value: '50.00',
        products: [{ id: 'x', quantity: 1 }],
      },
    ],
  },
  {
    id: 2,
    name: 'SEDEX',
    custom_price: 52.5,
    custom_delivery_time: 2,
    company: { id: 1, name: 'Correios' },
  },
  {
    id: 3,
    name: '.Package',
    custom_price: '19.90',
    custom_delivery_time: 5,
    company: { name: 'Jadlog' },
  },
  {
    id: 4,
    name: '.Com',
    error: 'Transportadora não atende este trecho.',
    company: { name: 'Jadlog' },
  },
];

/** Como a cotação responde a um token válido. */
export type ModoCotacao =
  | { status: number; corpo: unknown }
  | 'demora'
  | 'fora_do_ar'
  | 'limite'
  | 'recusa_token'
  | 'recusa_pedido';

/** Uma etiqueta no falso. */
export interface EtiquetaFalsa {
  status: 'pending' | 'paid' | 'generated' | 'posted' | 'delivered' | 'undelivered' | 'canceled';
  tracking: string | null;
  /** Código do próprio Melhor Envio, antes do da transportadora. */
  selfTracking?: string | null;
  protocol: string;
  /** Corpo recebido no carrinho. */
  corpo: Record<string, unknown>;
}

/** Rota de etiqueta (a alavanca de resposta perdida é por rota). */
export type RotaEtiqueta = 'cart' | 'checkout' | 'generate' | 'print' | 'cancel' | 'orders';

export interface ChamadaMelhorEnvio {
  metodo: string;
  caminho: string;
  corpo: Record<string, unknown>;
  autorizacao: string | undefined;
  agente: string | undefined;
}

export class MelhorEnvioFalso {
  /** Requisições recebidas, na ordem. */
  readonly chamadas: ChamadaMelhorEnvio[] = [];
  /** Todo código e token emitido: nada disso pode aparecer fora do cofre. */
  readonly emitidos: string[] = [];
  /** Roda antes de responder o /oauth/token. */
  antesDoToken: (() => Promise<void>) | null = null;
  private readonly codigos = new Set<string>();
  private readonly acessos = new Set<string>();
  private readonly renovacoes = new Set<string>();
  private proxima: { status: number; corpo: unknown } | null = null;
  /** Resposta da cotação a um token válido. */
  cotacao: ModoCotacao = { status: 200, corpo: SERVICOS_FALSOS };
  /** Pausa do modo `demora` (acima do MELHOR_ENVIO_TIMEOUT_MS dos testes). */
  demoraMs = 1500;
  /** Pacotes que o PAC monta na cotação padrão (cada um com todos os produtos recebidos). */
  volumesPac = 1;
  /** Etiquetas por id. */
  readonly etiquetas = new Map<string, EtiquetaFalsa>();
  /** Rotas cuja próxima chamada é feita e responde 502 (resposta perdida). */
  readonly perder = new Set<RotaEtiqueta>();
  /** Rotas que respondem 429 enquanto estiverem aqui. */
  readonly limitar = new Set<RotaEtiqueta>();
  /** Quantas compras o saldo ainda paga (null: sem limite); acabou, a compra responde 422. */
  saldoPara: number | null = null;
  /** O cancelamento responde 422. */
  recusarCancelamento = false;
  /** A próxima compra paga as etiquetas e mesmo assim responde 422 (recusa que não diz a verdade). */
  pagarERecusar = false;
  /** Roda antes de responder uma rota de etiqueta (ex.: outro processo agindo no meio). */
  antesDaEtiqueta: ((rota: RotaEtiqueta) => Promise<void>) | null = null;

  private constructor(
    private readonly servidor: Server,
    readonly url: string,
  ) {}

  static async iniciar(porta = 0): Promise<MelhorEnvioFalso> {
    const servidor = createServer();
    await new Promise<void>((pronto) => servidor.listen(porta, '127.0.0.1', pronto));
    const { port } = servidor.address() as AddressInfo;
    const falso = new MelhorEnvioFalso(servidor, `http://127.0.0.1:${port}`);
    servidor.on('request', (req, res) => {
      if (req.method === 'GET' && falso.paginaDeNavegador(req.url ?? '', res)) return;
      const partes: Buffer[] = [];
      req.on('data', (parte: Buffer) => partes.push(parte));
      req.on('end', () => {
        const texto = Buffer.concat(partes).toString('utf8');
        void falso
          .responder({
            metodo: req.method ?? 'GET',
            caminho: req.url ?? '',
            corpo: (texto ? JSON.parse(texto) : {}) as Record<string, unknown>,
            autorizacao: req.headers.authorization,
            agente: req.headers['user-agent'],
          })
          .then(({ status, corpo }) =>
            res
              .writeHead(status, { 'content-type': 'application/json' })
              .end(JSON.stringify(corpo)),
          );
      });
    });
    return falso;
  }

  /** O lojista autorizou: um código que vale uma vez. */
  autorizar(): string {
    const codigo = `codigo-${randomBytes(12).toString('hex')}`;
    this.codigos.add(codigo);
    this.emitidos.push(codigo);
    return codigo;
  }

  /**
   * Páginas que o navegador abre (só a demonstração local usa): a autorização volta direto ao
   * `redirect_uri` com um código novo e o `state`; a impressão mostra uma etiqueta de mentira.
   */
  private paginaDeNavegador(caminho: string, res: ServerResponse): boolean {
    const url = new URL(caminho, this.url);
    if (url.pathname === '/oauth/authorize') {
      const volta = url.searchParams.get('redirect_uri');
      // Só volta para endereço local (a demonstração roda na máquina do desenvolvedor).
      const local = (() => {
        try {
          const { protocol, hostname } = new URL(volta ?? '');
          return (
            /^https?:$/.test(protocol) && /^(localhost|127\.0\.0\.1|.+\.localhost)$/.test(hostname)
          );
        } catch {
          return false;
        }
      })();
      if (!volta || !local) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('redirect_uri?');
        return true;
      }
      const destino = new URL(volta);
      destino.searchParams.set('code', this.autorizar());
      destino.searchParams.set('state', url.searchParams.get('state') ?? '');
      res.writeHead(302, { location: destino.toString() }).end();
      return true;
    }
    if (/^\/imprimir\/[0-9a-f]+$/.test(url.pathname)) {
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Etiqueta de demonstração</title>' +
            '<body style="font-family:sans-serif;padding:2rem"><h1>Etiqueta de demonstração</h1>' +
            '<p>Página do servidor falso do Melhor Envio. Nada aqui vale para postar.</p></body></html>',
        );
      return true;
    }
    return false;
  }

  /** A próxima chamada a /oauth/token recebe esta resposta. */
  responderToken(status: number, corpo: unknown): void {
    this.proxima = { status, corpo };
  }

  /** Nenhum token de acesso emitido vale mais (401). */
  revogarAcessos(): void {
    this.acessos.clear();
  }

  chamadasDeToken(): ChamadaMelhorEnvio[] {
    return this.chamadas.filter((c) => c.caminho === '/oauth/token');
  }

  chamadasDeCotacao(): ChamadaMelhorEnvio[] {
    return this.chamadas.filter((c) => c.caminho === '/api/v2/me/shipment/calculate');
  }

  chamadasDe(rota: RotaEtiqueta): ChamadaMelhorEnvio[] {
    return this.chamadas.filter((c) => rotaDe(c.caminho) === rota);
  }

  /**
   * Aviso de rastreio como o provedor o envia, assinado com o segredo do aplicativo (fatia 8e).
   * Não muda a etiqueta: o aviso pode dizer uma coisa e a consulta, outra.
   */
  webhook(
    id: string,
    evento: string,
    mudancas: Record<string, unknown> = {},
  ): { corpo: string; assinatura: string } {
    const e = this.etiquetas.get(id);
    const opcoes = e?.corpo.options as { tags?: unknown } | undefined;
    const corpo = JSON.stringify({
      event: `order.${evento}`,
      data: {
        id,
        protocol: e?.protocol ?? null,
        status: evento,
        tracking: e?.tracking ?? null,
        self_tracking: e?.selfTracking ?? null,
        tags: opcoes?.tags ?? [],
        tracking_url: 'https://rastreio.invalid/nunca-usar',
        ...mudancas,
      },
    });
    return { corpo, assinatura: assinarWebhook(corpo) };
  }

  /** A transportadora recebeu o pacote: não cancela mais. */
  postar(id: string): void {
    this.etiquetas.get(id)!.status = 'posted';
  }

  limpar(): void {
    this.chamadas.length = 0;
    this.etiquetas.clear();
    this.perder.clear();
    this.limitar.clear();
    this.saldoPara = null;
    this.volumesPac = 1;
    this.recusarCancelamento = false;
    this.pagarERecusar = false;
    this.antesDaEtiqueta = null;
    this.proxima = null;
    this.antesDoToken = null;
    this.cotacao = { status: 200, corpo: SERVICOS_FALSOS };
  }

  async fechar(): Promise<void> {
    this.servidor.closeAllConnections();
    await new Promise((pronto) => this.servidor.close(pronto));
  }

  private async responder(
    chamada: ChamadaMelhorEnvio,
  ): Promise<{ status: number; corpo: unknown }> {
    this.chamadas.push(chamada);
    if (chamada.caminho === '/oauth/token') return this.token(chamada.corpo);
    const rota = rotaDe(chamada.caminho);
    if (rota) {
      if (!this.acessos.has(chamada.autorizacao?.replace('Bearer ', '') ?? '')) {
        return { status: 401, corpo: { message: 'Unauthenticated.' } };
      }
      if (this.limitar.has(rota)) return { status: 429, corpo: { message: 'Too Many Attempts.' } };
      await this.antesDaEtiqueta?.(rota);
      const resposta = this.etiqueta(rota, chamada);
      if (this.perder.delete(rota)) return { status: 502, corpo: { message: 'Bad Gateway' } };
      return resposta;
    }
    if (chamada.caminho === '/api/v2/me/shipment/calculate') {
      const negado = { status: 401, corpo: { message: 'Unauthenticated.' } };
      if (!this.acessos.has(chamada.autorizacao?.replace('Bearer ', '') ?? '')) return negado;
      const modo = this.cotacao;
      if (modo === 'demora') {
        await new Promise((pronto) => setTimeout(pronto, this.demoraMs));
        return { status: 200, corpo: SERVICOS_FALSOS };
      }
      if (modo === 'fora_do_ar') return { status: 502, corpo: { message: 'Bad Gateway' } };
      if (modo === 'limite') return { status: 429, corpo: { message: 'Too Many Attempts.' } };
      if (modo === 'recusa_token') return negado;
      if (modo === 'recusa_pedido') return { status: 422, corpo: { message: 'Invalid.' } };
      if (modo.corpo !== SERVICOS_FALSOS) return modo;
      // O PAC empacota os produtos recebidos, mais um id estranho (a API deve descartá-lo).
      const produtos = (chamada.corpo.products as { id: string; quantity: number }[]).map((p) => ({
        id: p.id,
        quantity: p.quantity,
      }));
      return {
        status: 200,
        corpo: SERVICOS_FALSOS.map((s) =>
          'packages' in s && s.packages
            ? {
                ...s,
                packages: Array.from({ length: this.volumesPac }, () => s.packages[0]!).map(
                  (p) => ({ ...p, products: [...produtos, { id: 'estranho', quantity: 1 }] }),
                ),
              }
            : s,
        ),
      };
    }
    return { status: 404, corpo: {} };
  }

  private etiqueta(
    rota: RotaEtiqueta,
    { caminho, corpo }: ChamadaMelhorEnvio,
  ): { status: number; corpo: unknown } {
    const ids = (corpo.orders as string[] | undefined) ?? [];
    const naoAchou = { status: 404, corpo: { message: 'Not found.' } };
    switch (rota) {
      case 'cart': {
        const id = randomUUID();
        this.etiquetas.set(id, {
          status: 'pending',
          tracking: null,
          protocol: `ORD-${randomBytes(4).toString('hex')}`,
          corpo,
        });
        return { status: 200, corpo: { id, service: corpo.service } };
      }
      case 'checkout': {
        const etiquetas = ids.map((id) => this.etiquetas.get(id));
        if (etiquetas.some((e) => !e || e.status !== 'pending')) {
          return { status: 422, corpo: { message: 'Pedido já pago ou inexistente.' } };
        }
        if (this.saldoPara !== null && this.saldoPara-- <= 0) {
          return { status: 422, corpo: { message: 'Saldo insuficiente para a compra.' } };
        }
        for (const e of etiquetas) e!.status = 'paid';
        if (this.pagarERecusar) {
          this.pagarERecusar = false;
          return { status: 422, corpo: { message: 'Não foi possível concluir a compra.' } };
        }
        return { status: 200, corpo: { purchase: { id: randomUUID(), status: 'paid' } } };
      }
      case 'generate': {
        const resultado: Record<string, unknown> = {};
        for (const id of ids) {
          const e = this.etiquetas.get(id);
          if (e?.status === 'paid') {
            e.status = 'generated';
            e.tracking = `ME${randomBytes(5).toString('hex').toUpperCase()}BR`;
          }
          resultado[id] = { status: e?.status === 'generated', message: 'ok' };
        }
        return { status: 200, corpo: resultado };
      }
      case 'print':
        if (ids.some((id) => this.etiquetas.get(id)?.status !== 'generated')) return naoAchou;
        return {
          status: 200,
          corpo: { url: `${this.url}/imprimir/${randomBytes(6).toString('hex')}` },
        };
      case 'cancel': {
        const id = (corpo.order as { id: string }).id;
        const e = this.etiquetas.get(id);
        if (!e) return naoAchou;
        if (this.recusarCancelamento || ['posted', 'delivered', 'undelivered'].includes(e.status)) {
          return { status: 422, corpo: { error: { message: 'Não foi possível cancelar.' } } };
        }
        e.status = 'canceled';
        return { status: 200, corpo: { [id]: { canceled: true } } };
      }
      case 'orders': {
        const id = caminho.split('/').at(-1)!;
        const e = this.etiquetas.get(id);
        if (!e) return naoAchou;
        const quando = '2026-12-21 10:00:00';
        const passou = (...estados: EtiquetaFalsa['status'][]) =>
          estados.includes(e.status) ? quando : null;
        return {
          status: 200,
          corpo: {
            id,
            protocol: e.protocol,
            status: e.status === 'generated' ? 'released' : e.status,
            tracking: e.tracking,
            self_tracking: e.selfTracking ?? null,
            paid_at: passou('paid', 'generated', 'posted', 'delivered', 'undelivered'),
            generated_at: passou('generated', 'posted', 'delivered', 'undelivered'),
            posted_at: passou('posted', 'delivered', 'undelivered'),
            delivered_at: passou('delivered'),
            canceled_at: passou('canceled'),
            to: e.corpo.to,
          },
        };
      }
    }
  }

  private async token(corpo: Record<string, unknown>): Promise<{ status: number; corpo: unknown }> {
    await this.antesDoToken?.();
    if (this.proxima) {
      const resposta = this.proxima;
      this.proxima = null;
      return resposta;
    }
    const { clientId, clientSecret } = APLICATIVO_FALSO;
    if (corpo.client_id !== Number(clientId) || corpo.client_secret !== clientSecret) {
      return { status: 401, corpo: { error: 'invalid_client' } };
    }
    const valeu =
      corpo.grant_type === 'authorization_code'
        ? this.codigos.delete(String(corpo.code))
        : this.renovacoes.delete(String(corpo.refresh_token));
    if (!valeu) return { status: 400, corpo: { error: 'invalid_grant' } };
    const acesso = `acesso-${randomBytes(24).toString('hex')}`;
    const renovacao = `renovacao-${randomBytes(24).toString('hex')}`;
    this.acessos.add(acesso);
    this.renovacoes.add(renovacao);
    this.emitidos.push(acesso, renovacao);
    return {
      status: 200,
      corpo: {
        token_type: 'Bearer',
        expires_in: 2_592_000,
        access_token: acesso,
        refresh_token: renovacao,
      },
    };
  }
}

/** `X-ME-Signature`: HMAC-SHA256 do corpo com o segredo do aplicativo, em base64. */
export const assinarWebhook = (corpo: string, segredo = APLICATIVO_FALSO.clientSecret): string =>
  createHmac('sha256', segredo).update(corpo).digest('base64');

function rotaDe(caminho: string): RotaEtiqueta | null {
  if (caminho === '/api/v2/me/cart') return 'cart';
  if (caminho.startsWith('/api/v2/me/orders/')) return 'orders';
  const rota = /^\/api\/v2\/me\/shipment\/(checkout|generate|print|cancel)$/.exec(caminho)?.[1];
  return (rota as RotaEtiqueta | undefined) ?? null;
}
