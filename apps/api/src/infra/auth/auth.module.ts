import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ContextoInterceptor } from '../contexto/contexto.interceptor.js';
import { AUTENTICADOR, AutenticadorIndisponivel } from './autenticador.js';
import { GuardAutenticacao } from './guard-autenticacao.js';
import { GuardLojista } from './guard-lojista.js';

/**
 * Autenticação (guard global, negação por padrão) e contexto da requisição. Os testes trocam o
 * AUTENTICADOR por um falso com overrideProvider; o falso fica em test/, fora do build.
 */
@Global()
@Module({
  providers: [
    { provide: AUTENTICADOR, useClass: AutenticadorIndisponivel },
    { provide: APP_GUARD, useClass: GuardAutenticacao },
    { provide: APP_INTERCEPTOR, useClass: ContextoInterceptor },
    GuardLojista,
  ],
  exports: [AUTENTICADOR, GuardLojista],
})
export class AuthModule {}
