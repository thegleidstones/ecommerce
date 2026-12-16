import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ContextoInterceptor } from '../contexto/contexto.interceptor.js';
import { AUTENTICADOR } from './autenticador.js';
import { AutenticadorSessao } from './autenticador-sessao.js';
import { COFRE_SEGREDOS, type CofreSegredos, CofreSegredosLocal } from './cofre-segredos.js';
import { GuardAutenticacao } from './guard-autenticacao.js';
import { GuardLojista } from './guard-lojista.js';
import { GuardOrigem } from './guard-origem.js';
import { GuardSessaoLojista } from './guard-sessao-lojista.js';
import { LimitesService } from './limites.service.js';
import { SessoesService } from './sessoes.service.js';

/**
 * Autenticação (decisão 0003): guards globais na ordem origem → autenticação (negação por padrão),
 * sessões no Redis, limites de tentativas e cofre de segredos. Os testes podem trocar o
 * AUTENTICADOR por um falso com overrideProvider; o falso fica em test/, fora do build.
 */
@Global()
@Module({
  providers: [
    SessoesService,
    LimitesService,
    { provide: AUTENTICADOR, useClass: AutenticadorSessao },
    {
      provide: COFRE_SEGREDOS,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): CofreSegredos => {
        if (!configuracao.CHAVE_SEGREDOS) throw new Error('CHAVE_SEGREDOS não configurada.');
        return new CofreSegredosLocal(configuracao.CHAVE_SEGREDOS);
      },
    },
    { provide: APP_GUARD, useClass: GuardOrigem },
    { provide: APP_GUARD, useClass: GuardAutenticacao },
    { provide: APP_INTERCEPTOR, useClass: ContextoInterceptor },
    GuardLojista,
    GuardSessaoLojista,
  ],
  exports: [
    AUTENTICADOR,
    COFRE_SEGREDOS,
    SessoesService,
    LimitesService,
    GuardLojista,
    GuardSessaoLojista,
  ],
})
export class AuthModule {}
