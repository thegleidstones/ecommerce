import { Controller, Header, HttpCode, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Publica, Webhook } from '../../infra/auth/metadados.js';
import { WebhooksFreteService } from './webhooks-frete.service.js';

/**
 * Webhook de rastreio do Melhor Envio (etapa 5, fatia 8e). Um por aplicativo, então sem loja no
 * caminho: a autenticação é a assinatura, e a loja sai da tag que nós pusemos na etiqueta.
 */
@Controller('webhooks/frete')
@Publica()
@Webhook()
export class WebhooksFreteController {
  constructor(private readonly webhooks: WebhooksFreteService) {}

  @Post('melhor_envio')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async melhorEnvio(@Req() requisicao: FastifyRequest): Promise<{ recebido: true }> {
    // Repetido ou sem utilidade também responde 200: o provedor para de reenviar.
    await this.webhooks.receber(requisicao.headers['x-me-signature'], requisicao.rawBody);
    return { recebido: true };
  }
}
