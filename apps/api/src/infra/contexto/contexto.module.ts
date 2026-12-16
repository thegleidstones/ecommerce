import { Global, Module } from '@nestjs/common';
import { ContextoRequisicao } from './contexto.js';

@Global()
@Module({
  providers: [ContextoRequisicao],
  exports: [ContextoRequisicao],
})
export class ContextoModule {}
