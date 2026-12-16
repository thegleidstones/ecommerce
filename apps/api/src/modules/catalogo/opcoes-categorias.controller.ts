import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  atualizarCategoriaEntradaSchema,
  atualizarOpcaoEntradaSchema,
  atualizarOpcaoValorEntradaSchema,
  criarCategoriaEntradaSchema,
  criarOpcaoEntradaSchema,
  opcaoValorEntradaSchema,
  type AtualizarCategoriaEntrada,
  type AtualizarOpcaoEntrada,
  type AtualizarOpcaoValorEntrada,
  type CategoriaResposta,
  type CriarCategoriaEntrada,
  type CriarOpcaoEntrada,
  type ListaCategoriasResposta,
  type ListaOpcoesResposta,
  type OpcaoResposta,
  type OpcaoValorEntrada,
  type OpcaoValorResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { CategoriasService } from './categorias.service.js';
import { OpcoesService } from './opcoes.service.js';

const uuid = new ParseUUIDPipe();

/** Opções de variação (Tamanho, Cor) e seus valores. */
@Controller('painel/opcoes')
export class OpcoesController {
  constructor(private readonly opcoes: OpcoesService) {}

  @Get()
  @AcessoLojista('catalogo.ler')
  @Header('Cache-Control', 'no-store')
  listar(): Promise<ListaOpcoesResposta> {
    return this.opcoes.listar();
  }

  @Post()
  @AcessoLojista('catalogo.editar')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  criar(
    @Body(new ValidacaoZod(criarOpcaoEntradaSchema)) entrada: CriarOpcaoEntrada,
  ): Promise<OpcaoResposta> {
    return this.opcoes.criar(entrada);
  }

  @Patch(':id')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  atualizar(
    @Param('id', uuid) id: string,
    @Body(new ValidacaoZod(atualizarOpcaoEntradaSchema)) entrada: AtualizarOpcaoEntrada,
  ): Promise<OpcaoResposta> {
    return this.opcoes.atualizar(id, entrada);
  }

  @Delete(':id')
  @AcessoLojista('catalogo.editar')
  @HttpCode(204)
  apagar(@Param('id', uuid) id: string): Promise<void> {
    return this.opcoes.apagar(id);
  }

  @Post(':id/valores')
  @AcessoLojista('catalogo.editar')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  criarValor(
    @Param('id', uuid) id: string,
    @Body(new ValidacaoZod(opcaoValorEntradaSchema)) entrada: OpcaoValorEntrada,
  ): Promise<OpcaoValorResposta> {
    return this.opcoes.criarValor(id, entrada);
  }

  @Patch(':id/valores/:valorId')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  atualizarValor(
    @Param('id', uuid) id: string,
    @Param('valorId', uuid) valorId: string,
    @Body(new ValidacaoZod(atualizarOpcaoValorEntradaSchema)) entrada: AtualizarOpcaoValorEntrada,
  ): Promise<OpcaoValorResposta> {
    return this.opcoes.atualizarValor(id, valorId, entrada);
  }

  @Delete(':id/valores/:valorId')
  @AcessoLojista('catalogo.editar')
  @HttpCode(204)
  apagarValor(
    @Param('id', uuid) id: string,
    @Param('valorId', uuid) valorId: string,
  ): Promise<void> {
    return this.opcoes.apagarValor(id, valorId);
  }
}

@Controller('painel/categorias')
export class CategoriasController {
  constructor(private readonly categorias: CategoriasService) {}

  @Get()
  @AcessoLojista('catalogo.ler')
  @Header('Cache-Control', 'no-store')
  listar(): Promise<ListaCategoriasResposta> {
    return this.categorias.listar();
  }

  @Post()
  @AcessoLojista('catalogo.editar')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  criar(
    @Body(new ValidacaoZod(criarCategoriaEntradaSchema)) entrada: CriarCategoriaEntrada,
  ): Promise<CategoriaResposta> {
    return this.categorias.criar(entrada);
  }

  @Patch(':id')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  atualizar(
    @Param('id', uuid) id: string,
    @Body(new ValidacaoZod(atualizarCategoriaEntradaSchema)) entrada: AtualizarCategoriaEntrada,
  ): Promise<CategoriaResposta> {
    return this.categorias.atualizar(id, entrada);
  }

  @Delete(':id')
  @AcessoLojista('catalogo.editar')
  @HttpCode(204)
  apagar(@Param('id', uuid) id: string): Promise<void> {
    return this.categorias.apagar(id);
  }
}
