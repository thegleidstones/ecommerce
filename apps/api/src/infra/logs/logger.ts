import type { LoggerService } from '@nestjs/common';
import type { Servico } from '@ecommerce/contratos';
import { pino, type Logger } from 'pino';
import type { Configuracao } from '../../config/configuracao.js';

/** Logs em JSON na saída padrão, com campos sensíveis ocultos. */
export function criarLogger(configuracao: Configuracao, servico: Servico): Logger {
  return pino({
    level: configuracao.LOG_LEVEL,
    base: { servico, versao: configuracao.APP_VERSION },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.senha',
        '*.password',
        '*.token',
        '*.segredo',
      ],
      censor: '[oculto]',
    },
  });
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
