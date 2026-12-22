import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  type CadastrarLojaEntrada,
  type ConviteResposta,
  cadastrarLojaEntradaSchema,
  type DocumentoLojaResposta,
  type ListaLojasResposta,
  type ListarLojasConsulta,
  type LojaCadastradaResposta,
  listarLojasConsultaSchema,
  type LojaResposta,
  type SuspenderLojaEntrada,
  suspenderLojaEntradaSchema,
} from '@ecommerce/contratos';
import { AcessoEquipe } from '../../infra/plataforma/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { MasterLojasService } from './master-lojas.service.js';

/** Rotas do painel Master para lojas (guards próprios da equipe, separados dos do lojista). */
@Controller('master/lojas')
export class MasterLojasController {
  constructor(private readonly lojas: MasterLojasService) {}

  @Post()
  @AcessoEquipe('lojas.cadastrar')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  cadastrar(
    @Body(new ValidacaoZod(cadastrarLojaEntradaSchema)) entrada: CadastrarLojaEntrada,
  ): Promise<LojaCadastradaResposta> {
    return this.lojas.cadastrar(entrada);
  }

  /** Novo convite para o dono que ainda não definiu a senha. O link vai só para o e-mail dele. */
  @Post(':id/convite')
  @AcessoEquipe('lojas.convidar_dono')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  novoConvite(@Param('id', new ParseUUIDPipe()) id: string): Promise<ConviteResposta> {
    return this.lojas.novoConvite(id);
  }

  @Post(':id/ativar')
  @AcessoEquipe('lojas.ativar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  ativar(@Param('id', new ParseUUIDPipe()) id: string): Promise<LojaResposta> {
    return this.lojas.ativar(id);
  }

  /** Fecha a vitrine e o painel do lojista. O motivo fica só com a equipe. */
  @Post(':id/suspender')
  @AcessoEquipe('lojas.suspender')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  suspender(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ValidacaoZod(suspenderLojaEntradaSchema)) entrada: SuspenderLojaEntrada,
  ): Promise<LojaResposta> {
    return this.lojas.suspender(id, entrada.motivo);
  }

  @Post(':id/reativar')
  @AcessoEquipe('lojas.suspender')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reativar(@Param('id', new ParseUUIDPipe()) id: string): Promise<LojaResposta> {
    return this.lojas.reativar(id);
  }

  @Get()
  @AcessoEquipe('lojas.ler')
  @Header('Cache-Control', 'no-store')
  listar(
    @Query(new ValidacaoZod(listarLojasConsultaSchema)) consulta: ListarLojasConsulta,
  ): Promise<ListaLojasResposta> {
    return this.lojas.listar(consulta);
  }

  @Get(':id')
  @AcessoEquipe('lojas.ler')
  @Header('Cache-Control', 'no-store')
  detalhar(@Param('id', new ParseUUIDPipe()) id: string): Promise<LojaResposta> {
    return this.lojas.detalhar(id);
  }

  /** Documento completo: só administrador e financeiro; cada consulta fica auditada. */
  @Get(':id/documento')
  @AcessoEquipe('lojas.documento.ler')
  @Header('Cache-Control', 'no-store')
  revelarDocumento(@Param('id', new ParseUUIDPipe()) id: string): Promise<DocumentoLojaResposta> {
    return this.lojas.revelarDocumento(id);
  }
}
