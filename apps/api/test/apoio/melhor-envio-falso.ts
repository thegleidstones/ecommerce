import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * Servidor falso do Melhor Envio para os testes (etapa 5, fatia 8a), no formato da documentação:
 * /oauth/token (código e renovação, com rotação do refresh token) e a cotação que o teste de
 * conexão usa. Alavancas: próxima resposta do /oauth/token e uma pausa antes de responder.
 */
export const APLICATIVO_FALSO = { clientId: '4321', clientSecret: 'segredo-do-aplicativo-e2e' };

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

  limpar(): void {
    this.chamadas.length = 0;
    this.proxima = null;
    this.antesDoToken = null;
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
      return this.acessos.has(chamada.autorizacao?.replace('Bearer ', '') ?? '')
        ? { status: 200, corpo: [{ id: 1, name: 'PAC', custom_price: '20.00' }] }
        : { status: 401, corpo: { message: 'Unauthenticated.' } };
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
