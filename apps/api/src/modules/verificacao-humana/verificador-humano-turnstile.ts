import { ServiceUnavailableException } from '@nestjs/common';
import type { VerificacaoVitrine } from '@ecommerce/contratos';
import { z } from 'zod';
import { lerComTeto } from '../../infra/http/ler-com-teto.js';
import { chaveSecretaDeTeste } from './chaves-teste-turnstile.js';
import type { VerificadorHumano } from './verificador-humano.js';

/** Registro mínimo de log: o Logger do Nest serve. */
export interface LogTurnstile {
  warn(dados: Record<string, unknown>, mensagem: string): void;
}

export interface OpcoesTurnstile {
  /** Endereço do siteverify. */
  url: string;
  /** Pública: vai para a página. */
  chaveSite: string;
  /** Só vai no corpo da chamada; nunca em log ou erro. */
  chaveSecreta: string;
  /** O desafio só vale se foi resolvido numa página deste domínio ou de um subdomínio. */
  dominioLojas: string;
  timeoutMs: number;
  log: LogTurnstile;
  /** Para testes; padrão: o fetch global. */
  fetch?: typeof fetch;
}

/** Nome da ação que a loja informa ao desenhar o desafio (desafio-humano.tsx). */
export const ACAO_CHECKOUT = 'checkout';

/** A resposta tem algumas centenas de bytes. */
const TETO_RESPOSTA = 16 * 1024;

/** Recusas do token do visitante. Qualquer outro código é problema nosso ou da Cloudflare. */
const TOKEN_RECUSADO = new Set([
  'invalid-input-response',
  'timeout-or-duplicate',
  'missing-input-response',
]);

/** Código de erro que pode ir ao log (só identificador). */
const CODIGO = /^[a-z0-9-]{1,64}$/;

const respostaSchema = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
  'error-codes': z.array(z.string()).default([]),
});

/**
 * Turnstile da Cloudflare (etapa 5, fatia 7; docs/integracoes/turnstile.md). Conferência síncrona,
 * no pedido do comprador: uma tentativa só, com timeout. Sem resposta confiável, 503 (decidido em
 * 21/12/2026: o checkout recusa, não libera). Token e chave secreta nunca vão a log ou erro.
 */
export class VerificadorHumanoTurnstile implements VerificadorHumano {
  readonly desafio: VerificacaoVitrine;
  private readonly fetch: typeof fetch;
  private readonly chaveDeTeste: boolean;

  constructor(private readonly opcoes: OpcoesTurnstile) {
    this.desafio = { provedor: 'turnstile', chaveSite: opcoes.chaveSite };
    this.fetch = opcoes.fetch ?? fetch;
    this.chaveDeTeste = chaveSecretaDeTeste(opcoes.chaveSecreta);
  }

  async verificar(token: string | null): Promise<boolean> {
    if (!token) return false;
    const resposta = await this.consultar(token);

    if (!resposta.success) {
      const codigos = resposta['error-codes'];
      if (codigos.length > 0 && codigos.every((codigo) => TOKEN_RECUSADO.has(codigo))) return false;
      // Chave secreta recusada, pedido malformado, erro interno ou código novo.
      this.opcoes.log.warn(
        { codigos: codigos.filter((codigo) => CODIGO.test(codigo)).slice(0, 5) },
        'Turnstile não conferiu o desafio',
      );
      throw indisponivel();
    }

    // As chaves de teste respondem sempre `example.com`, sem `action`.
    if (this.chaveDeTeste) return true;
    const motivo =
      resposta.action !== ACAO_CHECKOUT
        ? 'action'
        : !this.hostDaPlataforma(resposta.hostname)
          ? 'hostname'
          : null;
    if (motivo) {
      this.opcoes.log.warn({ motivo }, 'desafio do Turnstile resolvido em outro lugar');
      return false;
    }
    return true;
  }

  private hostDaPlataforma(hostname: string | undefined): boolean {
    const host = hostname?.toLowerCase();
    const { dominioLojas } = this.opcoes;
    return host === dominioLojas || (host?.endsWith(`.${dominioLojas}`) ?? false);
  }

  private async consultar(token: string): Promise<z.infer<typeof respostaSchema>> {
    let status: number;
    let texto: string | null;
    try {
      const resposta = await this.fetch(this.opcoes.url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ secret: this.opcoes.chaveSecreta, response: token }),
        signal: AbortSignal.timeout(this.opcoes.timeoutMs),
        redirect: 'error',
      });
      status = resposta.status;
      texto = await lerComTeto(resposta, TETO_RESPOSTA);
    } catch (falha) {
      // Nunca o erro original.
      const motivo = falha instanceof Error && falha.name === 'TimeoutError' ? 'timeout' : 'rede';
      this.opcoes.log.warn({ motivo }, 'chamada ao Turnstile falhou');
      throw indisponivel();
    }

    // Um 4xx ainda pode trazer os códigos de erro no corpo; 5xx nunca é resposta confiável.
    const lida = status < 500 && texto !== null ? lerResposta(texto) : null;
    // `success` só vale com 2xx.
    if (!lida || (lida.success && status >= 300)) {
      this.opcoes.log.warn({ status }, 'resposta inesperada do Turnstile');
      throw indisponivel();
    }
    return lida;
  }
}

function lerResposta(texto: string): z.infer<typeof respostaSchema> | null {
  try {
    return respostaSchema.safeParse(JSON.parse(texto)).data ?? null;
  } catch {
    return null;
  }
}

const indisponivel = () =>
  new ServiceUnavailableException({
    statusCode: 503,
    message: 'Não foi possível fazer a verificação agora. Tente de novo em instantes.',
    motivo: 'verificacao_indisponivel',
  });
