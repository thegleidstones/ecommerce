import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Observable } from 'rxjs';
import { ContextoRequisicao } from './contexto.js';

/**
 * Abre o contexto da requisição (AsyncLocalStorage) depois dos guards, com a loja e o ator que eles
 * conferiram. O handler roda dentro do run(): toda continuação assíncrona herda o contexto, e
 * requisições paralelas nunca compartilham um contexto.
 */
@Injectable()
export class ContextoInterceptor implements NestInterceptor {
  constructor(private readonly contexto: ContextoRequisicao) {}

  intercept(execucao: ExecutionContext, proximo: CallHandler): Observable<unknown> {
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    const acesso = requisicao.acesso;
    return new Observable((assinante) =>
      this.contexto.executar(
        {
          requestId: requisicao.id ?? null,
          tenantId: acesso?.tenantId ?? null,
          ator: acesso?.ator ?? null,
          ip: acesso?.ip ?? requisicao.ip ?? null,
        },
        () => proximo.handle().subscribe(assinante),
      ),
    );
  }
}
