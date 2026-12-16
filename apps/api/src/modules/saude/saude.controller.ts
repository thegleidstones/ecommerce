import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common';
import type { SaudeProntoResposta, SaudeVivoResposta } from '@ecommerce/contratos';
import { Publica } from '../../infra/auth/metadados.js';
import { SaudeService } from './saude.service.js';

/** Health checks: sem autenticação e sem dados de loja. */
@Controller('saude')
@Publica()
export class SaudeController {
  constructor(private readonly saude: SaudeService) {}

  @Get('vivo')
  @Header('Cache-Control', 'no-store')
  vivo(): SaudeVivoResposta {
    return this.saude.vivo();
  }

  @Get('pronto')
  @Header('Cache-Control', 'no-store')
  async pronto(): Promise<SaudeProntoResposta> {
    const resposta = await this.saude.pronto();
    if (resposta.status !== 'ok') {
      throw new ServiceUnavailableException(resposta);
    }
    return resposta;
  }
}
