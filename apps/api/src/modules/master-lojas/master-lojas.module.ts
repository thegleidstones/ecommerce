import { Module } from '@nestjs/common';
import { PlataformaModule } from '../../infra/plataforma/plataforma.module.js';
import { MasterLojasController } from './master-lojas.controller.js';
import { MasterLojasService } from './master-lojas.service.js';

/** Cadastro, listagem e ativação de lojas pelo Master (papel "plataforma" no banco). */
@Module({
  imports: [PlataformaModule],
  controllers: [MasterLojasController],
  providers: [MasterLojasService],
})
export class MasterLojasModule {}
