import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as esperar } from 'node:timers/promises';

/*
 * Servidor falso do Resend (etapa 6, fatia 1), no formato da documentação oficial: POST /emails com
 * Bearer e Idempotency-Key. A chave só fica guardada quando o envio dá certo; repetir com o mesmo
 * corpo devolve o mesmo id, com outro corpo dá 409, e durante o envio também. Alavancas: status de
 * falha, atraso, corpo cru e resposta perdida depois do envio.
 */
export const CHAVE_RESEND_FALSA = 're_chave-de-teste-do-e2e';

export interface EmailRecebido {
  id: string;
  chave: string;
  from: string;
  to: string[];
  reply_to?: string[];
  subject: string;
  html: string;
  text: string;
}

export class ResendFalso {
  /** E-mails que sairiam de verdade, na ordem. */
  readonly emails: EmailRecebido[] = [];
  /** Toda chamada recebida, inclusive as recusadas e repetidas. */
  readonly chamadas: { chave: string; userAgent: string; corpo: string }[] = [];
  private readonly guardadas = new Map<string, { corpo: string; id: string }>();
  private readonly emAndamento = new Set<string>();
  private falha: { status: number; nome: string } | null = null;
  private cru: { status: number; texto: string } | null = null;
  private atrasoMs = 0;
  private perder = false;

  private constructor(
    private readonly servidor: Server,
    readonly url: string,
  ) {}

  /** `pagina`: responde os GET (demonstração local). */
  static async iniciar(
    porta = 0,
    pagina?: (caminho: string, falso: ResendFalso) => string | null,
  ): Promise<ResendFalso> {
    const servidor = createServer();
    await new Promise<void>((pronto) => servidor.listen(porta, '127.0.0.1', pronto));
    const { port } = servidor.address() as AddressInfo;
    const falso = new ResendFalso(servidor, `http://127.0.0.1:${port}`);
    servidor.on('request', (req, res) => {
      if (req.method === 'GET') {
        const html = pagina?.(req.url ?? '/', falso) ?? null;
        res.writeHead(html === null ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html ?? 'não encontrado');
        return;
      }
      const partes: Buffer[] = [];
      req.on('data', (parte: Buffer) => partes.push(parte));
      req.on('end', () => void falso.atender(req, res, Buffer.concat(partes).toString('utf8')));
    });
    return falso;
  }

  falharCom(status: number, nome = 'application_error'): void {
    this.falha = { status, nome };
  }
  responderCru(texto: string, status = 200): void {
    this.cru = { status, texto };
  }
  atrasar(ms: number): void {
    this.atrasoMs = ms;
  }
  /** Envia, mas derruba a conexão antes de responder. */
  perderResposta(): void {
    this.perder = true;
  }
  /** Desliga as alavancas; os e-mails e as chaves guardadas ficam. */
  normalizar(): void {
    this.falha = null;
    this.cru = null;
    this.atrasoMs = 0;
    this.perder = false;
  }
  limpar(): void {
    this.normalizar();
    this.emails.length = 0;
    this.chamadas.length = 0;
  }

  async fechar(): Promise<void> {
    this.servidor.closeAllConnections();
    await new Promise((pronto) => this.servidor.close(pronto));
  }

  private async atender(req: IncomingMessage, res: ServerResponse, corpo: string): Promise<void> {
    const responder = (status: number, valor: unknown) =>
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(typeof valor === 'string' ? valor : JSON.stringify(valor));
    // Como o Resend, a mensagem do erro repete dados do pedido: nada disso pode chegar ao log.
    const erro = (status: number, name: string) =>
      responder(status, { statusCode: status, name, message: `Falhou: ${corpo}` });

    const chave = String(req.headers['idempotency-key'] ?? '');
    this.chamadas.push({ chave, userAgent: String(req.headers['user-agent'] ?? ''), corpo });
    if (req.method !== 'POST' || req.url !== '/emails') return void erro(404, 'not_found');
    if (req.headers.authorization !== `Bearer ${CHAVE_RESEND_FALSA}`) {
      return void erro(401, 'invalid_api_key');
    }
    if (this.emAndamento.has(chave)) return void erro(409, 'concurrent_idempotent_requests');
    this.emAndamento.add(chave);
    try {
      if (this.atrasoMs) await esperar(this.atrasoMs);
      if (this.falha) return void erro(this.falha.status, this.falha.nome);
      if (this.cru) return void responder(this.cru.status, this.cru.texto);
      const guardada = this.guardadas.get(chave);
      if (guardada) {
        if (guardada.corpo !== corpo) return void erro(409, 'invalid_idempotent_request');
        return void responder(200, { id: guardada.id });
      }
      const id = `email-${this.guardadas.size + 1}-${Date.now()}`;
      this.guardadas.set(chave, { corpo, id });
      this.emails.push({
        id,
        chave,
        ...(JSON.parse(corpo) as Omit<EmailRecebido, 'id' | 'chave'>),
      });
      if (this.perder) return void req.socket.destroy();
      responder(200, { id });
    } finally {
      this.emAndamento.delete(chave);
    }
  }
}
