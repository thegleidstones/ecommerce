import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import {
  ajustarEstoqueEntradaSchema,
  listarMovimentacoesConsultaSchema,
  type AjustarEstoqueEntrada,
  type ListaMovimentacoesResposta,
  type ListarMovimentacoesConsulta,
  type ListaSaldosResposta,
  type MovimentacaoResposta,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { EstoqueService } from './estoque.service.js';

const uuid = new ParseUUIDPipe();

/** Saldos e movimentações (seção 9). Ajuste por saldo absoluto, idempotente. */
@Controller('painel')
export class EstoqueController {
  constructor(private readonly estoque: EstoqueService) {}

  @Get('produtos/:id/estoque')
  @AcessoLojista('catalogo.ler')
  @Header('Cache-Control', 'no-store')
  saldos(@Param('id', uuid) produtoId: string): Promise<ListaSaldosResposta> {
    return this.estoque.listarSaldos(produtoId);
  }

  /** Devolve a movimentação gerada, ou `{ movimentacao: null }` se o saldo já era esse. */
  @Put('estoque/:variacaoId')
  @AcessoLojista('estoque.ajustar')
  @Header('Cache-Control', 'no-store')
  async ajustar(
    @Param('variacaoId', uuid) variacaoId: string,
    @Body(new ValidacaoZod(ajustarEstoqueEntradaSchema)) entrada: AjustarEstoqueEntrada,
  ): Promise<{ movimentacao: MovimentacaoResposta | null }> {
    return { movimentacao: await this.estoque.ajustar(variacaoId, entrada) };
  }

  @Get('estoque/:variacaoId/movimentacoes')
  @AcessoLojista('catalogo.ler')
  @Header('Cache-Control', 'no-store')
  movimentacoes(
    @Param('variacaoId', uuid) variacaoId: string,
    @Query(new ValidacaoZod(listarMovimentacoesConsultaSchema))
    consulta: ListarMovimentacoesConsulta,
  ): Promise<ListaMovimentacoesResposta> {
    return this.estoque.movimentacoes(variacaoId, consulta);
  }
}
