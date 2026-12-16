import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import type {
  ListaAuditoriaResposta,
  LojaPainelResposta,
  RegistroAuditoriaResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { PainelLojaService } from './painel-loja.service.js';

/** Rotas do painel do lojista (loja escolhida no cabeçalho x-loja e conferida pelo guard). */
@Controller('painel')
export class PainelLojaController {
  constructor(private readonly painel: PainelLojaService) {}

  @Get('loja')
  @AcessoLojista('loja.ler')
  @Header('Cache-Control', 'no-store')
  loja(): Promise<LojaPainelResposta> {
    return this.painel.lojaAtual();
  }

  @Get('auditoria')
  @AcessoLojista('auditoria.ler')
  @Header('Cache-Control', 'no-store')
  historico(): Promise<ListaAuditoriaResposta> {
    return this.painel.historico();
  }

  @Get('auditoria/:id')
  @AcessoLojista('auditoria.ler')
  @Header('Cache-Control', 'no-store')
  registro(@Param('id', new ParseUUIDPipe()) id: string): Promise<RegistroAuditoriaResposta> {
    return this.painel.registro(id);
  }
}
