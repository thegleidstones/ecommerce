import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * Servidor falso do Melhor Envio para os testes (etapas 5, fatias 8a e 8c), no formato da
 * documentação: /oauth/token (código e renovação, com rotação do refresh token) e a cotação.
 * Alavancas: próxima resposta do /oauth/token, uma pausa antes de responder e o modo da cotação
 * (resposta configurável, demora além do timeout, 5xx, 429 ou 401).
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

export interface ChamadaMelhorEnvio {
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

  private constructor(
    private readonly servidor: Server,
    readonly url: string,
  ) {}

  static async iniciar(): Promise<MelhorEnvioFalso> {
    const servidor = createServer();
    await new Promise<void>((pronto) => servidor.listen(0, '127.0.0.1', pronto));
    const { port } = servidor.address() as AddressInfo;
    const falso = new MelhorEnvioFalso(servidor, `http://127.0.0.1:${port}`);
    servidor.on('request', (req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (parte: Buffer) => partes.push(parte));
      req.on('end', () => {
        void falso
          .responder({
            caminho: req.url ?? '',
            corpo: JSON.parse(Buffer.concat(partes).toString('utf8')) as Record<string, unknown>,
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

  /** A próxima chamada a /oauth/token recebe esta resposta. */
  responderToken(status: number, corpo: unknown): void {
    this.proxima = { status, corpo };
  }

  chamadasDeToken(): ChamadaMelhorEnvio[] {
    return this.chamadas.filter((c) => c.caminho === '/oauth/token');
  }

  chamadasDeCotacao(): ChamadaMelhorEnvio[] {
    return this.chamadas.filter((c) => c.caminho === '/api/v2/me/shipment/calculate');
  }

  limpar(): void {
    this.chamadas.length = 0;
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
                packages: s.packages.map((p) => ({
                  ...p,
                  products: [...produtos, { id: 'estranho', quantity: 1 }],
                })),
              }
            : s,
        ),
      };
    }
    return { status: 404, corpo: {} };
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
