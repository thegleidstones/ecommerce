import { Body, Controller, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  alterarMetodosIntegracaoSchema,
  autorizarFreteSchema,
  concluirAutorizacaoFreteSchema,
  conectarIntegracaoCorpoSchema,
  provedorFreteSchema,
  provedorPagamentoSchema,
  type AlterarMetodosIntegracao,
  type AutorizacaoFreteResposta,
  type AutorizarFrete,
  type ConcluirAutorizacaoFrete,
  type ConectarIntegracaoCorpo,
  type IntegracaoResposta,
  type ListaIntegracoesResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AutorizacaoFreteService } from './autorizacao-frete.service.js';
import { IntegracoesService } from './integracoes.service.js';

const provedorParametro = new ValidacaoZod(provedorPagamentoSchema);
const freteParametro = new ValidacaoZod(provedorFreteSchema);

/**
 * Integrações da loja (etapa 5, fatia 1; decisão 0008). Só o dono (`integracoes.gerir`): define
 * para onde vai o dinheiro e o frete cobrado (fatia 8a; decisão 0009). Nenhuma resposta traz credencial.
 */
@Controller('painel/integracoes')
export class IntegracoesController {
  constructor(
    private readonly integracoes: IntegracoesService,
    private readonly autorizacao: AutorizacaoFreteService,
  ) {}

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
    return this.integracoes.conectar('pagamento', provedor, corpo);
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
    return this.integracoes.testar('pagamento', provedor);
  }

  @Post('pagamento/:provedor/ativar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  ativar(@Param('provedor', provedorParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.ativar('pagamento', provedor);
  }

  @Post('pagamento/:provedor/desativar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  desativar(@Param('provedor', provedorParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.desativar('pagamento', provedor);
  }

  /** Só o falso: o Melhor Envio conecta pela autorização (400 aqui). */
  @Put('frete/:provedor')
  @AcessoLojista('integracoes.gerir')
  @Header('Cache-Control', 'no-store')
  conectarFrete(
    @Param('provedor', freteParametro) provedor: string,
    @Body(new ValidacaoZod(conectarIntegracaoCorpoSchema)) corpo: ConectarIntegracaoCorpo,
  ): Promise<IntegracaoResposta> {
    return this.integracoes.conectar('frete', provedor, corpo);
  }

  /** Devolve a página do Melhor Envio em que o dono autoriza a plataforma. */
  @Post('frete/melhor_envio/autorizar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  autorizarFrete(
    @Body(new ValidacaoZod(autorizarFreteSchema)) { ambiente }: AutorizarFrete,
  ): Promise<AutorizacaoFreteResposta> {
    return this.autorizacao.autorizar(ambiente);
  }

  /** O painel manda o que voltou na URL de retorno. Guarda os tokens e pede novo teste. */
  @Post('frete/melhor_envio/concluir')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  concluirFrete(
    @Body(new ValidacaoZod(concluirAutorizacaoFreteSchema)) corpo: ConcluirAutorizacaoFrete,
  ): Promise<IntegracaoResposta> {
    return this.autorizacao.concluir(corpo);
  }

  /** 202: o teste roda no worker; o resultado aparece no GET. */
  @Post('frete/:provedor/testar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  testarFrete(@Param('provedor', freteParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.testar('frete', provedor);
  }

  /**
   * Apaga os tokens guardados e desativa (fatia 8b). Só o Melhor Envio: o falso não tem credencial.
   * Não revoga a autorização na conta do lojista no Melhor Envio.
   */
  @Post('frete/melhor_envio/desconectar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  desconectarFrete(): Promise<IntegracaoResposta> {
    return this.integracoes.desconectar('frete', 'melhor_envio');
  }

  @Post('frete/:provedor/ativar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  ativarFrete(@Param('provedor', freteParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.ativar('frete', provedor);
  }

  @Post('frete/:provedor/desativar')
  @AcessoLojista('integracoes.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  desativarFrete(@Param('provedor', freteParametro) provedor: string): Promise<IntegracaoResposta> {
    return this.integracoes.desativar('frete', provedor);
  }
}
