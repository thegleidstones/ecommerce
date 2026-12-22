import { Module } from '@nestjs/common';
import { WebhooksEmailController } from './webhooks-email.controller.js';
import { WebhooksEmailService } from './webhooks-email.service.js';

/** Só na API: o webhook do provedor de e-mail (fatia 2c). Quem envia é o worker. */
@Module({
  controllers: [WebhooksEmailController],
  providers: [WebhooksEmailService],
})
export class EmailsApiModule {}
