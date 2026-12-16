import { Module } from '@nestjs/common';
import { CredenciaisLojista } from '../../infra/banco/credenciais-lojista.service.js';
import { AuthLojistaController } from './auth-lojista.controller.js';
import { AuthLojistaService } from './auth-lojista.service.js';

/** Login do lojista (papel "login_lojista" no banco, só neste módulo). */
@Module({
  controllers: [AuthLojistaController],
  providers: [AuthLojistaService, CredenciaisLojista],
})
export class AuthLojistaModule {}
