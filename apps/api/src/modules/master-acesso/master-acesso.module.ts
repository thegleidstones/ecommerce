import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { VERIFICADOR_ACESSO_ASSISTIDO } from '../../infra/auth/acesso-assistido.js';
import { PlataformaModule } from '../../infra/plataforma/plataforma.module.js';
import { MasterAcessoController, PainelAcessoController } from './acesso-assistido.controller.js';
import { AcessoAssistidoService } from './acesso-assistido.service.js';
import { HistoricoAcessoInterceptor } from './historico-acesso.interceptor.js';
import { VerificadorAcessoService } from './verificador-acesso.service.js';

/** Acesso assistido (decisão 0011). Global: o GuardLojista, usado em todo o painel, o consulta. */
@Global()
@Module({
  imports: [PlataformaModule],
  controllers: [MasterAcessoController, PainelAcessoController],
  providers: [
    AcessoAssistidoService,
    { provide: VERIFICADOR_ACESSO_ASSISTIDO, useClass: VerificadorAcessoService },
    { provide: APP_INTERCEPTOR, useClass: HistoricoAcessoInterceptor },
  ],
  exports: [VERIFICADOR_ACESSO_ASSISTIDO],
})
export class MasterAcessoModule {}
