import {
  Body,
  Controller,
  createParamDecorator,
  Delete,
  type ExecutionContext,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  adicionarItemCarrinhoSchema,
  alterarItemCarrinhoSchema,
  type AdicionarItemCarrinho,
  type AlterarItemCarrinho,
  type CarrinhoVitrine,
} from '@ecommerce/contratos';
import type { FastifyRequest } from 'fastify';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AcessoVitrine } from './acesso-vitrine.js';
import { CarrinhoService } from './carrinho.service.js';

/** Token do carrinho, só o que veio no cabeçalho assinado (conferido pelo GuardVitrine). */
const TokenCarrinho = createParamDecorator(
  (_dados: unknown, execucao: ExecutionContext): string | null =>
    execucao.switchToHttp().getRequest<FastifyRequest>().carrinhoVitrine ?? null,
);

const variacaoIdSchema = adicionarItemCarrinhoSchema.shape.variacaoId;

/**
 * Carrinho do visitante (etapa 4a, fatia 5), chamado só pelo servidor da loja. Todas as rotas
 * devolvem o carrinho inteiro, relido do banco. Sem cache.
 */
@Controller('vitrine/carrinho')
@AcessoVitrine()
export class CarrinhoController {
  constructor(private readonly carrinho: CarrinhoService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  ler(@TokenCarrinho() token: string | null): Promise<CarrinhoVitrine> {
    return this.carrinho.ler(token);
  }

  @Post('itens')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  adicionar(
    @TokenCarrinho() token: string | null,
    @Body(new ValidacaoZod(adicionarItemCarrinhoSchema)) entrada: AdicionarItemCarrinho,
  ): Promise<CarrinhoVitrine> {
    return this.carrinho.adicionar(token, entrada);
  }

  @Patch('itens/:variacaoId')
  @Header('Cache-Control', 'no-store')
  alterar(
    @TokenCarrinho() token: string | null,
    @Param('variacaoId', new ValidacaoZod(variacaoIdSchema)) variacaoId: string,
    @Body(new ValidacaoZod(alterarItemCarrinhoSchema)) entrada: AlterarItemCarrinho,
  ): Promise<CarrinhoVitrine> {
    return this.carrinho.alterar(token, variacaoId, entrada.quantidade);
  }

  @Delete('itens/:variacaoId')
  @Header('Cache-Control', 'no-store')
  remover(
    @TokenCarrinho() token: string | null,
    @Param('variacaoId', new ValidacaoZod(variacaoIdSchema)) variacaoId: string,
  ): Promise<CarrinhoVitrine> {
    return this.carrinho.remover(token, variacaoId);
  }
}
