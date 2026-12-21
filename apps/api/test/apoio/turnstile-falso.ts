import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as esperar } from 'node:timers/promises';

/*
 * Servidor falso do siteverify do Turnstile para os testes (etapa 5, fatia 7), no formato da
 * documentação da Cloudflare: o token vale uma vez (depois, `timeout-or-duplicate`) e só com a
 * chave secreta certa. Alavancas: status de falha, atraso, corpo cru.
 */
export const SECRETA_FALSA = '0x4AAAAAAAsecreta-de-teste-do-e2e';
export const SITE_FALSA = '0x4AAAAAAAsitekey';

export interface DesafioResolvido {
  hostname?: string;
  action?: string;
}

export class TurnstileFalso {
  /** Corpos recebidos, na ordem. */
  readonly chamadas: Record<string, unknown>[] = [];
  private readonly tokens = new Map<string, DesafioResolvido>();
  private falha: number | null = null;
  private atrasoMs = 0;
  private corpo: { status: number; texto: string } | null = null;

  private constructor(
    private readonly servidor: Server,
    readonly url: string,
  ) {}

  static async iniciar(): Promise<TurnstileFalso> {
    const servidor = createServer();
    await new Promise<void>((pronto) => servidor.listen(0, '127.0.0.1', pronto));
    const { port } = servidor.address() as AddressInfo;
    const falso = new TurnstileFalso(servidor, `http://127.0.0.1:${port}/siteverify`);
    servidor.on('request', (req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (parte: Buffer) => partes.push(parte));
      req.on('end', () => {
        void falso
          .responder(Buffer.concat(partes).toString('utf8'))
          .then(({ status, texto }) =>
            res.writeHead(status, { 'content-type': 'application/json' }).end(texto),
          );
      });
    });
    return falso;
  }

  /** O visitante resolveu o desafio: o token passa a valer, uma vez. */
  emitir(token: string, desafio: DesafioResolvido = {}): string {
    this.tokens.set(token, { hostname: 'aurora.lojas.teste', action: 'checkout', ...desafio });
    return token;
  }

  falharCom(status: number): void {
    this.falha = status;
  }
  atrasar(ms: number): void {
    this.atrasoMs = ms;
  }
  responderCru(texto: string, status = 200): void {
    this.corpo = { status, texto };
  }
  limpar(): void {
    this.falha = null;
    this.atrasoMs = 0;
    this.corpo = null;
    this.chamadas.length = 0;
  }

  async fechar(): Promise<void> {
    this.servidor.closeAllConnections();
    await new Promise((pronto) => this.servidor.close(pronto));
  }

  private async responder(texto: string): Promise<{ status: number; texto: string }> {
    const corpo = JSON.parse(texto) as { secret?: string; response?: string };
    this.chamadas.push(corpo);
    if (this.atrasoMs) await esperar(this.atrasoMs);
    if (this.falha) return { status: this.falha, texto: '{}' };
    if (this.corpo) return this.corpo;
    const recusa = (codigo: string) => ({
      status: 200,
      texto: JSON.stringify({ success: false, 'error-codes': [codigo] }),
    });
    if (corpo.secret !== SECRETA_FALSA) return recusa('invalid-input-secret');
    const desafio = this.tokens.get(corpo.response ?? '');
    if (!desafio) return recusa('invalid-input-response');
    if (desafio === GASTO) return recusa('timeout-or-duplicate');
    this.tokens.set(corpo.response!, GASTO);
    return {
      status: 200,
      texto: JSON.stringify({
        success: true,
        challenge_ts: new Date().toISOString(),
        'error-codes': [],
        ...desafio,
      }),
    };
  }
}

const GASTO: DesafioResolvido = {};
