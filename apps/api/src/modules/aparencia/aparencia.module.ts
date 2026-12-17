import { Module } from '@nestjs/common';
import { ImagensLojaController } from './imagens-loja.controller.js';
import { ImagensLojaService } from './imagens-loja.service.js';
import { TemaController } from './tema.controller.js';
import { TemaService } from './tema.service.js';

/**
 * Aparência da loja (ARQUITETURA 8.9): tema como dados validados e as imagens que ele referencia
 * (logo e banners). A vitrine lê o tema publicado por tema.leitura.ts (GET /vitrine/loja).
 */
@Module({
  controllers: [TemaController, ImagensLojaController],
  providers: [TemaService, ImagensLojaService],
})
export class AparenciaModule {}
