import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  atualizarProdutoEntradaSchema,
  atualizarVariacaoEntradaSchema,
  criarProdutoEntradaSchema,
  edicaoMassaVariacoesEntradaSchema,
  gerarMatrizEntradaSchema,
  listarProdutosConsultaSchema,
  type AtualizarProdutoEntrada,
  type AtualizarVariacaoEntrada,
  type CriarProdutoEntrada,
  type EdicaoMassaVariacoesEntrada,
  type GerarMatrizEntrada,
  type ListaProdutosResposta,
  type ListarProdutosConsulta,
  type ProdutoPainelResposta,
  type VariacaoPainelResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { ProdutosService } from './produtos.service.js';

const uuid = new ParseUUIDPipe();

/** Produtos e variações no painel do lojista (loja no cabeçalho x-loja, conferida pelo guard). */
@Controller('painel')
export class ProdutosController {
  constructor(private readonly produtos: ProdutosService) {}

  @Get('produtos')
  @AcessoLojista('catalogo.ler')
  @Header('Cache-Control', 'no-store')
  listar(
    @Query(new ValidacaoZod(listarProdutosConsultaSchema)) consulta: ListarProdutosConsulta,
  ): Promise<ListaProdutosResposta> {
    return this.produtos.listar(consulta);
  }

  @Post('produtos')
  @AcessoLojista('catalogo.editar')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  criar(
    @Body(new ValidacaoZod(criarProdutoEntradaSchema)) entrada: CriarProdutoEntrada,
  ): Promise<ProdutoPainelResposta> {
    return this.produtos.criar(entrada);
  }

  // Antes de "produtos/:id" para não ser lido como id.
  @Patch('produtos/variacoes/massa')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  massa(
    @Body(new ValidacaoZod(edicaoMassaVariacoesEntradaSchema)) entrada: EdicaoMassaVariacoesEntrada,
  ): Promise<VariacaoPainelResposta[]> {
    return this.produtos.edicaoEmMassa(entrada);
  }

  @Get('produtos/:id')
  @AcessoLojista('catalogo.ler')
  @Header('Cache-Control', 'no-store')
  obter(@Param('id', uuid) id: string): Promise<ProdutoPainelResposta> {
    return this.produtos.obter(id);
  }

  @Patch('produtos/:id')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  atualizar(
    @Param('id', uuid) id: string,
    @Body(new ValidacaoZod(atualizarProdutoEntradaSchema)) entrada: AtualizarProdutoEntrada,
  ): Promise<ProdutoPainelResposta> {
    return this.produtos.atualizar(id, entrada);
  }

  @Post('produtos/:id/arquivar')
  @AcessoLojista('catalogo.editar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  arquivar(@Param('id', uuid) id: string): Promise<ProdutoPainelResposta> {
    return this.produtos.arquivar(id);
  }

  @Post('produtos/:id/variacoes/matriz')
  @AcessoLojista('catalogo.editar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  matriz(
    @Param('id', uuid) id: string,
    @Body(new ValidacaoZod(gerarMatrizEntradaSchema)) entrada: GerarMatrizEntrada,
  ): Promise<ProdutoPainelResposta> {
    return this.produtos.gerarMatriz(id, entrada);
  }

  @Patch('variacoes/:id')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  atualizarVariacao(
    @Param('id', uuid) id: string,
    @Body(new ValidacaoZod(atualizarVariacaoEntradaSchema)) entrada: AtualizarVariacaoEntrada,
  ): Promise<VariacaoPainelResposta> {
    return this.produtos.atualizarVariacao(id, entrada);
  }
}
