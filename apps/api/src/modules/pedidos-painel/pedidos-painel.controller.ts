import { Controller, Get, Header, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  listarPedidosConsultaSchema,
  type ListaPedidosPainelResposta,
  type ListarPedidosConsulta,
  type PedidoDetalhePainel,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { PedidosPainelService } from './pedidos-painel.service.js';

/**
 * Pedidos no painel do lojista (loja no cabeçalho x-loja, conferida pelo guard). Só leitura; a
 * leitura do lojista não é auditada, como no catálogo; o acesso assistido da equipe (Master), quando
 * existir, terá de auditar estas rotas (decisão 0007).
 */
@Controller('painel')
export class PedidosPainelController {
  constructor(private readonly pedidos: PedidosPainelService) {}

  @Get('pedidos')
  @AcessoLojista('pedidos.ler')
  @Header('Cache-Control', 'no-store')
  listar(
    @Query(new ValidacaoZod(listarPedidosConsultaSchema)) consulta: ListarPedidosConsulta,
  ): Promise<ListaPedidosPainelResposta> {
    return this.pedidos.listar(consulta);
  }

  @Get('pedidos/:id')
  @AcessoLojista('pedidos.ler')
  @Header('Cache-Control', 'no-store')
  obter(@Param('id', ParseUUIDPipe) id: string): Promise<PedidoDetalhePainel> {
    return this.pedidos.obter(id);
  }
}
