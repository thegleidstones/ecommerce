import { Controller, Get, Header } from '@nestjs/common';
import type { LojaVitrine } from '@ecommerce/contratos';
import { AcessoVitrine } from './acesso-vitrine.js';
import { VitrineService } from './vitrine.service.js';

/**
 * Rotas da vitrine, chamadas só pelo servidor da loja (BFF). O cache das páginas fica na loja
 * (por loja); a API responde sem cache compartilhado.
 */
@Controller('vitrine')
@AcessoVitrine()
export class VitrineController {
  constructor(private readonly vitrine: VitrineService) {}

  @Get('loja')
  @Header('Cache-Control', 'no-store')
  loja(): Promise<LojaVitrine> {
    return this.vitrine.loja();
  }
}
