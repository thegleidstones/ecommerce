import { Body, Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import {
  type AcaoEventosEntrada,
  acaoEventosEntradaSchema,
  type AcaoEventosResposta,
  type ListaEventosProblemaResposta,
  type ListarEventosProblemaConsulta,
  listarEventosProblemaConsultaSchema,
} from '@ecommerce/contratos';
import { AcessoEquipe } from '../../infra/plataforma/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { MasterEventosService } from './master-eventos.service.js';

/** Eventos do outbox que esgotaram as tentativas (etapa 7, fatia 4; decisão 0011). */
@Controller('master/eventos-problema')
export class MasterEventosController {
  constructor(private readonly eventos: MasterEventosService) {}

  @Get()
  @AcessoEquipe('eventos.reenviar')
  @Header('Cache-Control', 'no-store')
  listar(
    @Query(new ValidacaoZod(listarEventosProblemaConsultaSchema))
    consulta: ListarEventosProblemaConsulta,
  ): Promise<ListaEventosProblemaResposta> {
    return this.eventos.listar(consulta);
  }

  @Post('reenviar')
  @AcessoEquipe('eventos.reenviar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reenviar(
    @Body(new ValidacaoZod(acaoEventosEntradaSchema)) { ids }: AcaoEventosEntrada,
  ): Promise<AcaoEventosResposta> {
    return this.eventos.reenviar(ids);
  }

  @Post('descartar')
  @AcessoEquipe('eventos.descartar')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  descartar(
    @Body(new ValidacaoZod(acaoEventosEntradaSchema)) { ids }: AcaoEventosEntrada,
  ): Promise<AcaoEventosResposta> {
    return this.eventos.descartar(ids);
  }
}
