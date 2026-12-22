import { Module } from '@nestjs/common';
import { PlataformaModule } from '../../infra/plataforma/plataforma.module.js';
import { MasterAuthController } from './master-auth.controller.js';
import { MasterAuthService } from './master-auth.service.js';
import { SegundoFatorService } from './segundo-fator.service.js';

/** Login da equipe com segundo fator obrigatório (papel "plataforma" no banco). */
@Module({
  imports: [PlataformaModule],
  controllers: [MasterAuthController],
  providers: [MasterAuthService, SegundoFatorService],
  exports: [SegundoFatorService],
})
export class MasterAuthModule {}
