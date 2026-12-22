import { type DynamicModule, Module } from '@nestjs/common';
import { ConfiguracaoModule } from './config/configuracao.module.js';
import type { Configuracao } from './config/configuracao.js';
import { AuthModule } from './infra/auth/auth.module.js';
import { CofreModule } from './infra/auth/cofre.module.js';
import { BancoModule } from './infra/banco/banco.module.js';
import { ContextoModule } from './infra/contexto/contexto.module.js';
import { ErrosModule } from './infra/erros/erros.module.js';
import { FilasModule } from './infra/filas/filas.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { AuthLojistaModule } from './modules/auth-lojista/auth-lojista.module.js';
import { MasterAcessoModule } from './modules/master-acesso/master-acesso.module.js';
import { MasterAuthModule } from './modules/master-auth/master-auth.module.js';
import { MasterEquipeModule } from './modules/master-equipe/master-equipe.module.js';
import { MasterEventosModule } from './modules/master-eventos/master-eventos.module.js';
import { MasterLojasModule } from './modules/master-lojas/master-lojas.module.js';
import { AparenciaModule } from './modules/aparencia/aparencia.module.js';
import { CatalogoModule } from './modules/catalogo/catalogo.module.js';
import { EmailsApiModule } from './modules/emails/emails-api.module.js';
import { FreteApiModule } from './modules/frete/frete-api.module.js';
import { IntegracoesApiModule } from './modules/integracoes/integracoes-api.module.js';
import { PagamentosApiModule } from './modules/pagamentos/pagamentos-api.module.js';
import { PedidosModule } from './modules/pedidos/pedidos.module.js';
import { PedidosPainelModule } from './modules/pedidos-painel/pedidos-painel.module.js';
import { PainelLojaModule } from './modules/painel-loja/painel-loja.module.js';
import { SaudeModule } from './modules/saude/saude.module.js';
import { VitrineModule } from './modules/vitrine/vitrine.module.js';

/** Módulo raiz da API (HTTP). Módulos de domínio entram aqui. */
@Module({})
export class AppModule {
  static registrar(configuracao: Configuracao): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfiguracaoModule.registrar(configuracao),
        ContextoModule,
        ErrosModule,
        BancoModule.registrar('api'),
        RedisModule,
        FilasModule,
        CofreModule,
        AuthModule,
        SaudeModule.registrar('api'),
        AuthLojistaModule,
        MasterAuthModule,
        MasterEquipeModule,
        MasterLojasModule,
        MasterEventosModule,
        MasterAcessoModule,
        PainelLojaModule,
        CatalogoModule,
        AparenciaModule,
        VitrineModule,
        PedidosModule,
        PedidosPainelModule,
        PagamentosApiModule,
        IntegracoesApiModule,
        FreteApiModule,
        EmailsApiModule,
      ],
    };
  }
}
