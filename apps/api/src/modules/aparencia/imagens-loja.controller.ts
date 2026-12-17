import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  solicitarEnvioImagemAparenciaEntradaSchema,
  type EnvioImagemResposta,
  type ImagemAparenciaResposta,
  type ListaImagensAparenciaResposta,
  type SolicitarEnvioImagemAparenciaEntrada,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { ImagensLojaService } from './imagens-loja.service.js';

const uuid = new ParseUUIDPipe();

/**
 * Imagens da aparência (logo e banners do tema): o navegador envia direto ao armazenamento por PUT
 * assinado, confirma, e o worker gera as versões WebP. A tela vem na fatia 4 da 4c.
 */
@Controller('painel/aparencia/imagens')
export class ImagensLojaController {
  constructor(private readonly imagens: ImagensLojaService) {}

  @Get()
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  listar(): Promise<ListaImagensAparenciaResposta> {
    return this.imagens.listar();
  }

  @Post('envio')
  @AcessoLojista('aparencia.editar')
  @Header('Cache-Control', 'no-store')
  solicitarEnvio(
    @Body(new ValidacaoZod(solicitarEnvioImagemAparenciaEntradaSchema))
    entrada: SolicitarEnvioImagemAparenciaEntrada,
  ): Promise<EnvioImagemResposta> {
    return this.imagens.solicitarEnvio(entrada);
  }

  @Post(':id/substituir')
  @AcessoLojista('aparencia.editar')
  @Header('Cache-Control', 'no-store')
  substituir(
    @Param('id', uuid) imagemId: string,
    @Body(new ValidacaoZod(solicitarEnvioImagemAparenciaEntradaSchema))
    entrada: SolicitarEnvioImagemAparenciaEntrada,
  ): Promise<EnvioImagemResposta> {
    return this.imagens.substituir(imagemId, entrada);
  }

  @Post(':id/confirmar')
  @HttpCode(200)
  @AcessoLojista('aparencia.editar')
  @Header('Cache-Control', 'no-store')
  confirmar(@Param('id', uuid) imagemId: string): Promise<ImagemAparenciaResposta> {
    return this.imagens.confirmar(imagemId);
  }

  @Delete(':id')
  @HttpCode(204)
  @AcessoLojista('aparencia.editar')
  @Header('Cache-Control', 'no-store')
  async apagar(@Param('id', uuid) imagemId: string): Promise<void> {
    await this.imagens.apagar(imagemId);
  }
}
