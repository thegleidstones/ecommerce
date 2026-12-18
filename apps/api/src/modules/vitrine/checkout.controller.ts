import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  checkoutEntradaSchema,
  cotacaoFreteEntradaSchema,
  type CheckoutEntrada,
  type CotacaoFreteEntrada,
  type CotacaoFreteResposta,
  type PagamentoVitrineResposta,
  type PedidoResposta,
} from '@ecommerce/contratos';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AcessoVitrine } from './acesso-vitrine.js';
import { ChaveIdempotencia } from './chave-idempotencia.js';
import { CheckoutService } from './checkout.service.js';
import { TokenCarrinho } from './token-carrinho.js';

/** Frete, checkout e pedido do comprador, chamados só pelo servidor da loja. Sem cache. */
@Controller('vitrine')
@AcessoVitrine()
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  /** Formas de pagamento aceitas agora (etapa 5, fatia 4b). Sem cache: reflete o painel na hora. */
  @Get('pagamento')
  @Header('Cache-Control', 'no-store')
  pagamento(): Promise<PagamentoVitrineResposta> {
    return this.checkout.pagamento();
  }

  @Post('frete/cotacao')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  cotar(
    @TokenCarrinho() token: string | null,
    @Body(new ValidacaoZod(cotacaoFreteEntradaSchema)) entrada: CotacaoFreteEntrada,
  ): Promise<CotacaoFreteResposta> {
    return this.checkout.cotarFrete(token, entrada.cep);
  }

  @Post('checkout')
  @Header('Cache-Control', 'no-store')
  async finalizar(
    @TokenCarrinho() token: string | null,
    @ChaveIdempotencia() chave: string | null,
    @Body(new ValidacaoZod(checkoutEntradaSchema)) entrada: CheckoutEntrada,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<PedidoResposta> {
    // A chave vem da assinatura (v3), com o formato já conferido: nunca do cabeçalho cru.
    if (!chave) throw new BadRequestException('Chave de idempotência ausente.');
    // Em minúsculas, para o mesmo UUID não mudar de forma entre a gravação e a repetição.
    const resultado = await this.checkout.finalizar(token, chave.toLowerCase(), entrada);
    resposta.status(resultado.repetido ? 200 : 201);
    return resultado.pedido;
  }

  /** Botão de teste da loja: só com o provedor falso (fatia 4b). 202: a confirmação vem depois. */
  @Post('pedidos/:id/simular-pagamento')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  simularPagamento(
    @TokenCarrinho() token: string | null,
    @Param('id', new ValidacaoZod(z.uuid())) id: string,
  ): Promise<PedidoResposta> {
    return this.checkout.simularPagamento(token, id);
  }

  @Get('pedidos/:id')
  @Header('Cache-Control', 'no-store')
  pedido(
    @TokenCarrinho() token: string | null,
    @Param('id', new ValidacaoZod(z.uuid())) id: string,
  ): Promise<PedidoResposta> {
    return this.checkout.pedido(token, id);
  }
}
