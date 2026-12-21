import { Body, Controller, Get, Header, Put } from '@nestjs/common';
import { freteLojaSchema, type FreteLoja, type FreteLojaResposta } from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { DadosEnvioService } from './dados-envio.service.js';

/** Dados de envio da loja (decisão 0009). Só o dono: têm documento e definem a contingência. */
@Controller('painel/frete')
export class DadosEnvioController {
  constructor(private readonly dados: DadosEnvioService) {}

  @Get()
  @AcessoLojista('integracoes.gerir')
  @Header('Cache-Control', 'no-store')
  ler(): Promise<FreteLojaResposta> {
    return this.dados.ler();
  }

  @Put()
  @AcessoLojista('integracoes.gerir')
  @Header('Cache-Control', 'no-store')
  salvar(@Body(new ValidacaoZod(freteLojaSchema)) corpo: FreteLoja): Promise<FreteLojaResposta> {
    return this.dados.salvar(corpo);
  }
}
