import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  CABECALHO_IDEMPOTENCIA,
  chaveIdempotenciaSchema,
  checkoutEntradaSchema,
  cotacaoFreteEntradaSchema,
  type CheckoutEntrada,
  type CotacaoFreteEntrada,
  type CotacaoFreteResposta,
  type PedidoResposta,
} from '@ecommerce/contratos';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AcessoVitrine } from './acesso-vitrine.js';
import { CheckoutService } from './checkout.service.js';
import { TokenCarrinho } from './token-carrinho.js';

/** Frete, checkout e pedido do comprador, chamados só pelo servidor da loja. Sem cache. */
@Controller('vitrine')
@AcessoVitrine()
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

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
    @Headers(CABECALHO_IDEMPOTENCIA) cabecalho: string | undefined,
    @Body(new ValidacaoZod(checkoutEntradaSchema)) entrada: CheckoutEntrada,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<PedidoResposta> {
    const chave = chaveIdempotenciaSchema.safeParse(cabecalho);
    if (!chave.success) throw new BadRequestException('Chave de idempotência ausente ou inválida.');
    // Em minúsculas, para o mesmo UUID não mudar de forma entre a gravação e a repetição.
    const resultado = await this.checkout.finalizar(token, chave.data.toLowerCase(), entrada);
    resposta.status(resultado.repetido ? 200 : 201);
    return resultado.pedido;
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
