import { Module } from '@nestjs/common';
import { ImagensLojaProcessamentoService } from './imagens-loja-processamento.service.js';

/** Parte da aparência que roda no worker: processamento das imagens da loja (fila `imagens`). */
@Module({
  providers: [ImagensLojaProcessamentoService],
  exports: [ImagensLojaProcessamentoService],
})
export class AparenciaWorkerModule {}
