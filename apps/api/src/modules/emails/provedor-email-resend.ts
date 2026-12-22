import { z } from 'zod';
import { lerComTeto } from '../../infra/http/ler-com-teto.js';
import { ErroProvedorEmail, type MensagemEmail, type ProvedorEmail } from './provedor-email.js';

/** Registro mínimo de log: o Logger do Nest serve. */
export interface LogResend {
  warn(dados: Record<string, unknown>, mensagem: string): void;
  error(dados: Record<string, unknown>, mensagem: string): void;
}

export interface OpcoesResend {
  /** Origem da API, sem barra no fim. */
  url: string;
  /** Só vai no cabeçalho da chamada; nunca em log ou erro. */
  chaveApi: string;
  timeoutMs: number;
  log: LogResend;
  /** Para testes; padrão: o fetch global. */
  fetch?: typeof fetch;
}

/** A resposta tem algumas dezenas de bytes. */
const TETO_RESPOSTA = 16 * 1024;

const enviadoSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
/** Nome do erro (`rate_limit_exceeded`): só identificador, pode ir ao log. */
const erroSchema = z.object({ name: z.string().regex(/^[a-z0-9_]{1,64}$/) });

/**
 * Resend (etapa 6, fatia 1; docs/integracoes/resend.md), por HTTP, sem SDK. Uma tentativa por
 * chamada: quem repete é a fila, sempre com a mesma chave de idempotência. A mensagem de erro do
 * Resend pode trazer o destinatário: só o status e o nome do erro vão ao log.
 */
export class ProvedorEmailResend implements ProvedorEmail {
  readonly nome = 'resend';
  private readonly fetch: typeof fetch;

  constructor(private readonly opcoes: OpcoesResend) {
    this.fetch = opcoes.fetch ?? fetch;
  }

  async enviar(mensagem: MensagemEmail): Promise<{ idExterno: string | null }> {
    const { status, texto } = await this.chamar(mensagem);

    if (status >= 200 && status < 300) {
      const enviado = ler(enviadoSchema, texto);
      if (enviado) return { idExterno: enviado.id };
      this.opcoes.log.warn({ status }, 'resposta ilegível do Resend');
      throw new ErroProvedorEmail('resposta_invalida', 'Resposta ilegível do provedor.', true);
    }

    const erro = ler(erroSchema, texto)?.name;
    // A chave só fica guardada quando o primeiro envio deu certo: o corpo mudou, o e-mail já saiu.
    if (status === 409 && erro === 'invalid_idempotent_request') return { idExterno: null };

    if (status === 401 || status === 403) {
      this.opcoes.log.error({ status, erro }, 'o Resend recusou a chave de API ou o remetente');
      throw new ErroProvedorEmail('credenciais_invalidas', 'Provedor recusou o acesso.', false);
    }
    if (status === 409 || status === 429 || status >= 500) {
      this.opcoes.log.warn({ status, erro }, 'Resend indisponível para o envio');
      throw new ErroProvedorEmail(
        status === 409 ? 'envio_em_andamento' : status === 429 ? 'limite' : 'provedor_indisponivel',
        'Provedor não aceitou o envio agora.',
        true,
      );
    }
    this.opcoes.log.warn({ status, erro }, 'o Resend recusou o e-mail');
    throw new ErroProvedorEmail('requisicao_recusada', 'Provedor recusou o e-mail.', false);
  }

  private async chamar(mensagem: MensagemEmail): Promise<{ status: number; texto: string | null }> {
    try {
      const resposta = await this.fetch(`${this.opcoes.url}/emails`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${this.opcoes.chaveApi}`,
          'idempotency-key': mensagem.chaveIdempotencia,
          // Obrigatório: sem ele o Resend responde 403.
          'user-agent': 'plataforma-ecommerce/1.0',
        },
        body: JSON.stringify({
          from: mensagem.remetente,
          to: [mensagem.para],
          ...(mensagem.responderPara ? { reply_to: [mensagem.responderPara] } : {}),
          subject: mensagem.assunto,
          html: mensagem.html,
          text: mensagem.texto,
          tags: Object.entries(mensagem.etiquetas).map(([name, value]) => ({ name, value })),
        }),
        signal: AbortSignal.timeout(this.opcoes.timeoutMs),
        redirect: 'error',
      });
      return { status: resposta.status, texto: await lerComTeto(resposta, TETO_RESPOSTA) };
    } catch (falha) {
      // Nunca o erro original.
      const motivo = falha instanceof Error && falha.name === 'TimeoutError' ? 'timeout' : 'rede';
      this.opcoes.log.warn({ motivo }, 'chamada ao Resend falhou');
      throw new ErroProvedorEmail('provedor_indisponivel', 'Provedor não respondeu.', true);
    }
  }
}

function ler<T>(schema: z.ZodType<T>, texto: string | null): T | null {
  if (texto === null) return null;
  try {
    return schema.safeParse(JSON.parse(texto)).data ?? null;
  } catch {
    return null;
  }
}
