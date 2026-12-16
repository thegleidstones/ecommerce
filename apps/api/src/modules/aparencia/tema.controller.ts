import { Body, Controller, Get, Header, HttpCode, Post, Put } from '@nestjs/common';
import {
  publicarTemaEntradaSchema,
  salvarRascunhoTemaEntradaSchema,
  type PublicarTemaEntrada,
  type SalvarRascunhoTemaEntrada,
  type TemaPainelResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { TemaService } from './tema.service.js';

/** Tema da loja no painel: ler, salvar o rascunho e publicar. A tela Aparência vem na 4c. */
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
}
