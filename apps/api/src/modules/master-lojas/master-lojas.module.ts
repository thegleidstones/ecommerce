import { Module } from '@nestjs/common';
import { PlataformaModule } from '../../infra/plataforma/plataforma.module.js';
import { ResolucaoLojaModule } from '../vitrine/resolucao-loja.module.js';
import { MasterLojasController } from './master-lojas.controller.js';
import { MasterLojasService } from './master-lojas.service.js';

/** Cadastro, listagem, ativação e suspensão de lojas pelo Master (papel "plataforma" no banco). */
@Module({
  imports: [PlataformaModule, ResolucaoLojaModule],
  controllers: [MasterLojasController],
  providers: [MasterLojasService],
})
export class MasterLojasModule {}
