import { Module } from '@nestjs/common';
import { BancoPlataforma } from './banco-plataforma.service.js';
import { GuardEquipe } from './guard-equipe.js';

/**
 * Acesso do Master ao banco (papel "plataforma") e guard da equipe. Não é global: só os módulos
 * do Master importam (o lint proíbe importar src/infra/plataforma fora de src/modules/master-*).
 */
@Module({
  providers: [BancoPlataforma, GuardEquipe],
  exports: [BancoPlataforma, GuardEquipe],
})
export class PlataformaModule {}
