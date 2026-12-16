import {
  Body,
  Controller,
  Delete,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  atualizarImagemEntradaSchema,
  solicitarEnvioImagemEntradaSchema,
  type AtualizarImagemEntrada,
  type EnvioImagemResposta,
  type ImagemResposta,
  type SolicitarEnvioImagemEntrada,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { ImagensService } from './imagens.service.js';

const uuid = new ParseUUIDPipe();

/**
 * Imagens do produto (seção 8.8): o navegador envia direto ao armazenamento por PUT assinado,
 * confirma, e o worker gera as versões WebP.
 */
@Controller('painel')
export class ImagensController {
  constructor(private readonly imagens: ImagensService) {}

  @Post('produtos/:id/imagens/envio')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  solicitarEnvio(
    @Param('id', uuid) produtoId: string,
    @Body(new ValidacaoZod(solicitarEnvioImagemEntradaSchema)) entrada: SolicitarEnvioImagemEntrada,
  ): Promise<EnvioImagemResposta> {
    return this.imagens.solicitarEnvio(produtoId, entrada);
  }

  @Post('imagens/:id/substituir')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  substituir(
    @Param('id', uuid) imagemId: string,
    @Body(new ValidacaoZod(solicitarEnvioImagemEntradaSchema)) entrada: SolicitarEnvioImagemEntrada,
  ): Promise<EnvioImagemResposta> {
    return this.imagens.substituir(imagemId, entrada);
  }

  @Post('imagens/:id/confirmar')
  @HttpCode(200)
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  confirmar(@Param('id', uuid) imagemId: string): Promise<ImagemResposta> {
    return this.imagens.confirmar(imagemId);
  }

  @Patch('imagens/:id')
  @AcessoLojista('catalogo.editar')
  @Header('Cache-Control', 'no-store')
  atualizar(
    @Param('id', uuid) imagemId: string,
    @Body(new ValidacaoZod(atualizarImagemEntradaSchema)) entrada: AtualizarImagemEntrada,
  ): Promise<ImagemResposta> {
    return this.imagens.atualizar(imagemId, entrada);
  }

  @Delete('imagens/:id')
  @HttpCode(204)
  @AcessoLojista('catalogo.editar')
  async apagar(@Param('id', uuid) imagemId: string): Promise<void> {
    await this.imagens.apagar(imagemId);
  }
}
