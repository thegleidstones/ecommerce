import type { LoggerService } from '@nestjs/common';
import type { Servico } from '@ecommerce/contratos';
import { pino, type DestinationStream, type Logger } from 'pino';
import type { Configuracao } from '../../config/configuracao.js';
import { armazenamentoContexto } from '../contexto/contexto.js';

/** Logs em JSON na saída padrão, com campos sensíveis ocultos. */
export function criarLogger(
  configuracao: Pick<Configuracao, 'LOG_LEVEL' | 'APP_VERSION'>,
  servico: Servico,
  destino?: DestinationStream,
): Logger {
  const opcoes: pino.LoggerOptions = {
    level: configuracao.LOG_LEVEL,
    base: { servico, versao: configuracao.APP_VERSION },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Loja e requisição do contexto em todo log emitido dentro dele.
    mixin() {
      const contexto = armazenamentoContexto.getStore();
      return contexto
        ? { request_id: contexto.requestId, tenant_id: contexto.tenantId ?? undefined }
        : {};
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        // Vitrine: token do carrinho (vale como credencial), IP do comprador e assinatura.
        'req.headers["x-vitrine-carrinho"]',
        'req.headers["x-vitrine-ip"]',
        'req.headers["x-vitrine-assinatura"]',
        'res.headers["set-cookie"]',
        '*.senha',
        '*.password',
        '*.token',
        '*.segredo',
        'email',
        '*.email',
        'documento',
        '*.documento',
        '*.DATABASE_URL',
        '*.PLATAFORMA_DATABASE_URL',
        '*.LOGIN_DATABASE_URL',
        '*.SISTEMA_DATABASE_URL',
        '*.MIGRATOR_DATABASE_URL',
        '*.REDIS_URL',
        '*.APP_DB_PASSWORD',
        '*.PLATAFORMA_DB_PASSWORD',
        '*.SISTEMA_DB_PASSWORD',
        '*.MIGRATOR_DB_PASSWORD',
        '*.ARMAZENAMENTO_CHAVE_ACESSO',
        '*.ARMAZENAMENTO_CHAVE_SECRETA',
        // Cabeçalhos do envio de imagem. A URL assinada (campo `url`, nome genérico demais para
        // ocultar sem esconder `req.url`) nunca é registrada: não logar a resposta do envio.
        'cabecalhos',
        '*.cabecalhos',
      ],
      censor: '[oculto]',
    },
  };
  return destino ? pino(opcoes, destino) : pino(opcoes);
}

type Nivel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

/** Adapta o pino ao LoggerService do NestJS (mensagem, [stack], [contexto]). */
export class LoggerPino implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('info', mensagem, extras);
  }
  error(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('error', mensagem, extras);
  }
  warn(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('warn', mensagem, extras);
  }
  debug(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('debug', mensagem, extras);
  }
  verbose(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('trace', mensagem, extras);
  }
  fatal(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('fatal', mensagem, extras);
  }

  private escrever(nivel: Nivel, mensagem: unknown, extras: unknown[]): void {
    const ultimo = extras.at(-1);
    const contexto = typeof ultimo === 'string' ? ultimo : undefined;
    const stack = nivel === 'error' && extras.length > 1 ? extras[0] : undefined;
    const campos = { contexto, ...(typeof stack === 'string' ? { stack } : {}) };
    if (mensagem instanceof Error) {
      this.logger[nivel]({ ...campos, err: mensagem }, mensagem.message);
    } else if (typeof mensagem === 'string') {
      this.logger[nivel](campos, mensagem);
    } else {
      this.logger[nivel]({ ...campos, dados: mensagem });
    }
  }
}
