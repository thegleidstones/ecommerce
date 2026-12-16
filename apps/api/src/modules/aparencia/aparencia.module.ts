import { Module } from '@nestjs/common';
import { TemaController } from './tema.controller.js';
import { TemaService } from './tema.service.js';

/**
 * Aparência da loja (ARQUITETURA 8.9), fase 1: tema como dados validados. A vitrine lê o tema
 * publicado por tema.leitura.ts (GET /vitrine/loja).
 */
@Module({
  controllers: [TemaController],
  providers: [TemaService],
})
export class AparenciaModule {}
