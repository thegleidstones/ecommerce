import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import {
  type AvisosConta,
  avisosContaSchema,
  type ContatoLoja,
  contatoLojaSchema,
  type ListaAuditoriaResposta,
  type ListarAuditoriaConsulta,
  listarAuditoriaConsultaSchema,
  type LojaPainelResposta,
  type RegistroAuditoriaResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AvisosContaService } from './avisos-conta.service.js';
import { ContatoLojaService } from './contato-loja.service.js';
import { PainelLojaService } from './painel-loja.service.js';

/** Rotas do painel do lojista (loja escolhida no cabeçalho x-loja e conferida pelo guard). */
@Controller('painel')
export class PainelLojaController {
  constructor(
    private readonly painel: PainelLojaService,
    private readonly contatoLoja: ContatoLojaService,
    private readonly avisosConta: AvisosContaService,
  ) {}

  @Get('loja')
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  loja(): Promise<LojaPainelResposta> {
    return this.painel.lojaAtual();
  }

  @Get('loja/contato')
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  contato(): Promise<ContatoLoja> {
    return this.contatoLoja.ler();
  }

  @Put('loja/contato')
  @AcessoLojista('loja.editar')
  @Header('Cache-Control', 'no-store')
  salvarContato(
    @Body(new ValidacaoZod(contatoLojaSchema)) corpo: ContatoLoja,
  ): Promise<ContatoLoja> {
    return this.contatoLoja.salvar(corpo);
  }

  @Get('conta/avisos')
  @AcessoLojista('avisos.receber')
  @Header('Cache-Control', 'no-store')
  avisos(): Promise<AvisosConta> {
    return this.avisosConta.ler();
  }

  @Put('conta/avisos')
  @AcessoLojista('avisos.receber')
  @Header('Cache-Control', 'no-store')
  salvarAvisos(
    @Body(new ValidacaoZod(avisosContaSchema)) corpo: AvisosConta,
  ): Promise<AvisosConta> {
    return this.avisosConta.salvar(corpo);
  }

  @Get('auditoria')
  @AcessoLojista('auditoria.ler')
  @Header('Cache-Control', 'no-store')
  historico(
    @Query(new ValidacaoZod(listarAuditoriaConsultaSchema)) consulta: ListarAuditoriaConsulta,
  ): Promise<ListaAuditoriaResposta> {
    return this.painel.historico(consulta);
  }

  @Get('auditoria/:id')
  @AcessoLojista('auditoria.ler')
  @Header('Cache-Control', 'no-store')
  registro(@Param('id', new ParseUUIDPipe()) id: string): Promise<RegistroAuditoriaResposta> {
    return this.painel.registro(id);
  }
}
