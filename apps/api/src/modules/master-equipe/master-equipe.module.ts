import { Module } from '@nestjs/common';
import { PlataformaModule } from '../../infra/plataforma/plataforma.module.js';
import { MasterAuthModule } from '../master-auth/master-auth.module.js';
import { MasterEquipeController } from './master-equipe.controller.js';
import { MasterEquipeService } from './master-equipe.service.js';

/** Pessoas da equipe do Master: criar, mudar papel, desativar e gerar o link de acesso. */
@Module({
  imports: [PlataformaModule, MasterAuthModule],
  controllers: [MasterEquipeController],
  providers: [MasterEquipeService],
})
export class MasterEquipeModule {}
