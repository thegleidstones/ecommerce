import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import {
  type ConfirmarAcaoEquipeEntrada,
  confirmarAcaoEquipeEntradaSchema,
  type CriarPessoaEntrada,
  criarPessoaEntradaSchema,
  type GerarLinkEntrada,
  gerarLinkEntradaSchema,
  type ListaEquipeResposta,
  type MudarPapelEntrada,
  mudarPapelEntradaSchema,
  type PessoaComLinkResposta,
  type PessoaEquipe,
} from '@ecommerce/contratos';
import { AcessoEquipe } from '../../infra/plataforma/decoradores.js';
import { IdDoCaminho } from '../../infra/validacao/uuid.pipe.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { MasterEquipeService } from './master-equipe.service.js';

/** Equipe do Master: só o administrador. Toda ação pede o código do aplicativo de quem age. */
@Controller('master/equipe')
export class MasterEquipeController {
  constructor(private readonly equipe: MasterEquipeService) {}

  @Get()
  @AcessoEquipe('equipe.gerir')
  @Header('Cache-Control', 'no-store')
  listar(): Promise<ListaEquipeResposta> {
    return this.equipe.listar();
  }

  /** O link de acesso aparece só nesta resposta. */
  @Post()
  @AcessoEquipe('equipe.gerir')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  criar(
    @Body(new ValidacaoZod(criarPessoaEntradaSchema)) entrada: CriarPessoaEntrada,
  ): Promise<PessoaComLinkResposta> {
    return this.equipe.criar(entrada);
  }

  @Post(':id/papel')
  @AcessoEquipe('equipe.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  mudarPapel(
    @Param('id', new IdDoCaminho()) id: string,
    @Body(new ValidacaoZod(mudarPapelEntradaSchema)) entrada: MudarPapelEntrada,
  ): Promise<PessoaEquipe> {
    return this.equipe.mudarPapel(id, entrada);
  }

  @Post(':id/desativar')
  @AcessoEquipe('equipe.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  desativar(
    @Param('id', new IdDoCaminho()) id: string,
    @Body(new ValidacaoZod(confirmarAcaoEquipeEntradaSchema)) entrada: ConfirmarAcaoEquipeEntrada,
  ): Promise<PessoaEquipe> {
    return this.equipe.desativar(id, entrada.codigo);
  }

  @Post(':id/reativar')
  @AcessoEquipe('equipe.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reativar(
    @Param('id', new IdDoCaminho()) id: string,
    @Body(new ValidacaoZod(confirmarAcaoEquipeEntradaSchema)) entrada: ConfirmarAcaoEquipeEntrada,
  ): Promise<PessoaEquipe> {
    return this.equipe.reativar(id, entrada.codigo);
  }

  /** Link novo (o anterior deixa de valer). Aparece só nesta resposta. */
  @Post(':id/link')
  @AcessoEquipe('equipe.gerir')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  gerarLink(
    @Param('id', new IdDoCaminho()) id: string,
    @Body(new ValidacaoZod(gerarLinkEntradaSchema)) entrada: GerarLinkEntrada,
  ): Promise<PessoaComLinkResposta> {
    return this.equipe.gerarLink(id, entrada);
  }
}
