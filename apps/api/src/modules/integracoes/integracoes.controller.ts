import { Body, Controller, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  alterarMetodosIntegracaoSchema,
  conectarIntegracaoCorpoSchema,
  provedorPagamentoSchema,
  type AlterarMetodosIntegracao,
  type ConectarIntegracaoCorpo,
  type IntegracaoResposta,
  type ListaIntegracoesResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { IntegracoesService } from './integracoes.service.js';

const provedorParametro = new ValidacaoZod(provedorPagamentoSchema);

/**
 * Integrações da loja (etapa 5, fatia 1; decisão 0008). Só o dono (`integracoes.gerir`): define
 * para onde vai o dinheiro. Nenhuma resposta traz credencial.
 */
@Controller('painel/integracoes')
export class IntegracoesController {
  constructor(private readonly integracoes: IntegracoesService) {}

  @Get()
  @AcessoLojista('integracoes.gerir')
  @Header('Cache-Control', 'no-store')
  listar(): Promise<ListaIntegracoesResposta> {
    return this.integracoes.listar();
  }

  @Put('pagamento/:provedor')
  @AcessoLojista('integracoes.gerir')
  @Header('Cache-Control', 'no-store')
  conectar(
    @Param('provedor', provedorParametro) provedor: string,
    @Body(new ValidacaoZod(conectarIntegracaoCorpoSchema)) corpo: ConectarIntegracaoCorpo,
  ): Promise<IntegracaoResposta> {
    return this.integracoes.conectar(provedor, corpo);
  }

  /** Formas de pagamento aceitas (etapa 5, fatia 4a). Não exige novo teste. */
  @Put('pagamento/:provedor/metodos')
  @AcessoLojista('integracoes.gerir')
  @Header('Cache-Control', 'no-store')
  alterarMetodos(
    @Param('provedor', provedorParametro) provedor: string,
    @Body(new ValidacaoZod(alterarMetodosIntegracaoSchema)) corpo: AlterarMetodosIntegracao,
  ): Promise<IntegracaoResposta> {
    return this.integracoes.alterarMetodos(provedor, corpo);
  }

  /** 202: o teste roda no worker; o resultado aparece no GET. */
  @Post('pagamento/:provedor/testar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  testar(@Param('provedor', provedorParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.testar(provedor);
  }

  @Post('pagamento/:provedor/ativar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  ativar(@Param('provedor', provedorParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.ativar(provedor);
  }

  @Post('pagamento/:provedor/desativar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  desativar(@Param('provedor', provedorParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.desativar(provedor);
  }
}
