import { Controller, Header, HttpCode, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Publica, Webhook } from '../../infra/auth/metadados.js';
import { WebhooksEmailService } from './webhooks-email.service.js';

/**
 * Webhook do Resend (etapa 6, fatia 2c). Um por conta da plataforma, então sem loja no caminho: a
 * autenticação é a assinatura, e a loja sai da etiqueta que nós pusemos no envio.
 */
@Controller('webhooks/email')
@Publica()
@Webhook()
export class WebhooksEmailController {
  constructor(private readonly webhooks: WebhooksEmailService) {}

  @Post('resend')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async resend(@Req() requisicao: FastifyRequest): Promise<{ recebido: true }> {
    const { headers } = requisicao;
    // Repetido ou sem utilidade também responde 200: o provedor para de reenviar.
    await this.webhooks.receber(
      {
        id: headers['svix-id'],
        timestamp: headers['svix-timestamp'],
        assinatura: headers['svix-signature'],
      },
      requisicao.rawBody,
    );
    return { recebido: true };
  }
}
