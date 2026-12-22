import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  type AcessoAssistidoIniciado,
  type AcessoAssistidoResposta,
  type IniciarAcessoAssistidoEntrada,
  iniciarAcessoAssistidoEntradaSchema,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { AcessoEquipe } from '../../infra/plataforma/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AcessoAssistidoService } from './acesso-assistido.service.js';

@Controller('master/lojas')
export class MasterAcessoController {
  constructor(private readonly acessos: AcessoAssistidoService) {}

  @Post(':id/acesso-assistido')
  @AcessoEquipe('lojas.acessar')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  iniciar(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ValidacaoZod(iniciarAcessoAssistidoEntradaSchema))
    entrada: IniciarAcessoAssistidoEntrada,
  ): Promise<AcessoAssistidoIniciado> {
    return this.acessos.iniciar(id, entrada);
  }
}

/** Dentro do painel do lojista, com o cabeçalho do acesso. */
@Controller('painel/acesso-assistido')
export class PainelAcessoController {
  constructor(private readonly acessos: AcessoAssistidoService) {}

  @Get()
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  consultar(): Promise<AcessoAssistidoResposta> {
    return this.acessos.consultar();
  }

  @Post('encerrar')
  @AcessoLojista('loja.ler')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  encerrar(): Promise<void> {
    return this.acessos.encerrar();
  }
}
