import { type ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

/** Só o que identifica o erro sem dado pessoal: nome, código e restrição do Postgres. */
export function resumoDoErro(erro: unknown): Record<string, string> {
  const resumo: Record<string, string> = {};
  const atual = erro instanceof Error ? erro : null;
  resumo.tipo = atual?.name ?? typeof erro;
  const causa = (atual as { cause?: unknown } | null)?.cause ?? atual;
  const { code, constraint } = (causa ?? {}) as { code?: unknown; constraint?: unknown };
  if (typeof code === 'string') resumo.codigo = code;
  if (typeof constraint === 'string') resumo.restricao = constraint;
  return resumo;
}

/**
 * Erros inesperados (não HTTP) viram 500 genérico. No log vai só o resumo: a mensagem de erros do
 * Drizzle traz a consulta e os parâmetros, e o `detail` do pg traz valores (CPF, e-mail).
 */
@Catch()
export class FiltroExcecoes extends BaseExceptionFilter {
  private readonly logger = new Logger('FiltroExcecoes');

  override catch(erro: unknown, host: ArgumentsHost): void {
    if (erro instanceof HttpException) {
      super.catch(erro, host);
      return;
    }
    this.logger.error(resumoDoErro(erro), 'erro inesperado');
    const adaptador = this.httpAdapterHost!.httpAdapter;
    adaptador.reply(
      host.switchToHttp().getResponse(),
      { statusCode: 500, message: 'Erro interno.' },
      500,
    );
  }
}
