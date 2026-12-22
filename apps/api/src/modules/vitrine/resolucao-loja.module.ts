import { Module } from '@nestjs/common';
import { ResolucaoLojaService } from './resolucao-loja.service.js';

/**
 * Resolução Host → loja, à parte da vitrine: quem muda o status da loja (o Master, na API, e o
 * consumidor dos eventos, no worker) só precisa invalidar o cache.
 */
@Module({ providers: [ResolucaoLojaService], exports: [ResolucaoLojaService] })
export class ResolucaoLojaModule {}
