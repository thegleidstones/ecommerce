import { Controller, Header, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Publica, Webhook } from '../../infra/auth/metadados.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { WebhooksPagamentoService } from './webhooks-pagamento.service.js';

/**
 * Webhooks dos provedores de pagamento (fatia 4b). Públicos e fora de /vitrine: a autenticação é a
 * assinatura do provedor, conferida antes de qualquer gravação. A loja vem do caminho e só vale
 * depois da assinatura; mesmo assim a confirmação consulta o provedor na loja.
 */
@Controller('webhooks/pagamentos')
@Publica()
@Webhook()
export class WebhooksPagamentoController {
  constructor(private readonly webhooks: WebhooksPagamentoService) {}

  @Post('falso/:tenantId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async falso(
    @Param('tenantId', new ValidacaoZod(z.uuid())) tenantId: string,
    @Req() requisicao: FastifyRequest,
  ): Promise<{ recebido: true }> {
    // Repetido também responde 200: o provedor para de reenviar.
    await this.webhooks.receber('falso', tenantId, requisicao.headers, requisicao.rawBody);
    return { recebido: true };
  }
}
