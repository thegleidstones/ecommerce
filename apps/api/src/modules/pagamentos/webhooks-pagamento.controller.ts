import { Controller, Header, HttpCode, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { provedorPagamentoSchema } from '@ecommerce/contratos';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Publica, Webhook } from '../../infra/auth/metadados.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { WebhooksPagamentoService } from './webhooks-pagamento.service.js';

/**
 * Webhooks dos provedores de pagamento (fatia 4b; rota genérica na etapa 5, fatia 3a). Públicos e
 * fora de /vitrine: a autenticação é a assinatura do provedor, conferida antes de qualquer gravação.
 * A loja vem do caminho e só vale depois da assinatura; mesmo assim a confirmação consulta o
 * provedor na loja. Provedor fora do contrato: 404, como se a rota não existisse.
 */
@Controller('webhooks/pagamentos')
@Publica()
@Webhook()
export class WebhooksPagamentoController {
  constructor(private readonly webhooks: WebhooksPagamentoService) {}

  @Post(':provedor/:tenantId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async receber(
    @Param('provedor') provedor: string,
    @Param('tenantId', new ValidacaoZod(z.uuid())) tenantId: string,
    @Req() requisicao: FastifyRequest,
  ): Promise<{ recebido: true }> {
    const nome = provedorPagamentoSchema.safeParse(provedor);
    if (!nome.success) throw new NotFoundException();
    // Repetido também responde 200: o provedor para de reenviar.
    await this.webhooks.receber(nome.data, tenantId, requisicao.headers, requisicao.rawBody);
    return { recebido: true };
  }
}
