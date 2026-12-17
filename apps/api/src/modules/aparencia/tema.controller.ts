import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import {
  listarVersoesTemaConsultaSchema,
  publicarTemaEntradaSchema,
  restaurarVersaoTemaEntradaSchema,
  salvarRascunhoTemaEntradaSchema,
  versaoTemaParametroSchema,
  type ListarVersoesTemaConsulta,
  type ListaVersoesTemaResposta,
  type PublicarTemaEntrada,
  type RestaurarVersaoTemaEntrada,
  type RestaurarVersaoTemaResposta,
  type SalvarRascunhoTemaEntrada,
  type TemaPainelResposta,
  type VersaoTemaResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { TemaService } from './tema.service.js';

const versaoParametro = new ValidacaoZod(versaoTemaParametroSchema);

/**
 * Tema da loja no painel: ler, salvar o rascunho, publicar e o histórico de publicações (listar,
 * abrir e restaurar uma para o rascunho). A tela Aparência vem na 4c.
 */
@Controller('painel/tema')
export class TemaController {
  constructor(private readonly tema: TemaService) {}

  @Get()
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  ler(): Promise<TemaPainelResposta> {
    return this.tema.ler();
  }

  @Put('rascunho')
  @AcessoLojista('aparencia.editar')
  @Header('Cache-Control', 'no-store')
  salvarRascunho(
    @Body(new ValidacaoZod(salvarRascunhoTemaEntradaSchema)) entrada: SalvarRascunhoTemaEntrada,
  ): Promise<TemaPainelResposta> {
    return this.tema.salvarRascunho(entrada);
  }

  @Post('publicar')
  @AcessoLojista('aparencia.editar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  publicar(
    @Body(new ValidacaoZod(publicarTemaEntradaSchema)) entrada: PublicarTemaEntrada,
  ): Promise<TemaPainelResposta> {
    return this.tema.publicar(entrada);
  }

  @Get('versoes')
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  listarVersoes(
    @Query(new ValidacaoZod(listarVersoesTemaConsultaSchema)) consulta: ListarVersoesTemaConsulta,
  ): Promise<ListaVersoesTemaResposta> {
    return this.tema.listarVersoes(consulta);
  }

  @Get('versoes/:versao')
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  lerVersao(@Param('versao', versaoParametro) versao: number): Promise<VersaoTemaResposta> {
    return this.tema.lerVersao(versao);
  }

  @Post('versoes/:versao/restaurar')
  @AcessoLojista('aparencia.editar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  restaurarVersao(
    @Param('versao', versaoParametro) versao: number,
    @Body(new ValidacaoZod(restaurarVersaoTemaEntradaSchema)) entrada: RestaurarVersaoTemaEntrada,
  ): Promise<RestaurarVersaoTemaResposta> {
    return this.tema.restaurarVersao(versao, entrada);
  }
}
