import {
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
  listarPedidosConsultaSchema,
  type ListaPedidosPainelResposta,
  type ListarPedidosConsulta,
  type PagamentoPainel,
  type PedidoDetalhePainel,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { PedidosPainelService } from './pedidos-painel.service.js';

/**
 * Pedidos no painel do lojista (loja no cabeçalho x-loja, conferida pelo guard). Leitura, mais o
 * estorno de pagamento divergente (só o dono; etapa 5, fatia 5a, auditado no serviço). A leitura do lojista não é auditada, como no catálogo; o acesso assistido da equipe (Master), quando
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

  /**
   * Devolve ao comprador o dinheiro de um pagamento divergente (etapa 5, fatia 5a). 202: o estorno
   * roda no worker; o desfecho aparece no detalhe do pedido. 409 com o motivo (estornoConflitoSchema).
   */
  @Post('pedidos/:id/pagamentos/:pagamentoId/estornar')
  @AcessoLojista('pagamentos.estornar')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  estornar(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pagamentoId', ParseUUIDPipe) pagamentoId: string,
  ): Promise<PagamentoPainel> {
    return this.pedidos.estornar(id, pagamentoId);
  }
}
