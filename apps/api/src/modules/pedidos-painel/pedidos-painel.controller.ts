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
  type CompraEnvioEntrada,
  compraEnvioEntradaSchema,
  type EnvioPainel,
  type ImpressaoEnvioResposta,
  type OpcoesEnvioResposta,
  listarPedidosConsultaSchema,
  type ListaPedidosPainelResposta,
  type ListarPedidosConsulta,
  type PagamentoPainel,
  type PedidoDetalhePainel,
} from '@ecommerce/contratos';
import { AcessoLojista } from '../../infra/auth/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { CancelamentoPedidoService } from './cancelamento-pedido.service.js';
import { PedidosPainelService } from './pedidos-painel.service.js';

/**
 * Pedidos no painel do lojista (loja no cabeçalho x-loja, conferida pelo guard). Leitura, o estorno
 * de pagamento divergente (só o dono; etapa 5, fatia 5a), a etiqueta de envio (fatia 8d) e o
 * cancelamento do pedido pago (fatia 9a), os dois do dono e do gerente, auditados no serviço. A leitura do lojista não é auditada, como no catálogo; o acesso assistido da equipe (Master), quando
 * existir, terá de auditar estas rotas (decisão 0007).
 */
@Controller('painel')
export class PedidosPainelController {
  constructor(
    private readonly pedidos: PedidosPainelService,
    private readonly cancelamentos: CancelamentoPedidoService,
  ) {}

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
   * Cancela um pedido pago (etapa 5, fatia 9a). 202 com o detalhe: o pedido já está cancelado e os
   * itens no estoque; a devolução do dinheiro roda no worker. 409 com o motivo
   * (cancelamentoConflitoSchema).
   */
  @Post('pedidos/:id/cancelar')
  @AcessoLojista('pedidos.cancelar')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async cancelar(@Param('id', ParseUUIDPipe) id: string): Promise<PedidoDetalhePainel> {
    await this.cancelamentos.cancelar(id);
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

  /** Cotação nova para escolher o serviço da etiqueta (etapa 5, fatia 8d). Não grava nada. */
  @Post('pedidos/:id/envio/opcoes')
  @AcessoLojista('envios.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async opcoesEnvio(@Param('id', ParseUUIDPipe) id: string): Promise<OpcoesEnvioResposta> {
    return { opcoes: await this.pedidos.opcoesEnvio(id) };
  }

  /**
   * Compra as etiquetas (fatia 8d). 202: o worker compra e gera; o desfecho aparece no detalhe do
   * pedido. 409 com o motivo (envioConflitoSchema).
   */
  @Post('pedidos/:id/envio')
  @AcessoLojista('envios.gerir')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  comprarEnvio(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ValidacaoZod(compraEnvioEntradaSchema)) entrada: CompraEnvioEntrada,
  ): Promise<EnvioPainel> {
    return this.pedidos.comprarEnvio(id, entrada);
  }

  /** URL de impressão das etiquetas geradas, pedida na hora (fatia 8d). */
  @Post('pedidos/:id/envio/impressao')
  @AcessoLojista('envios.gerir')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  imprimirEnvio(@Param('id', ParseUUIDPipe) id: string): Promise<ImpressaoEnvioResposta> {
    return this.pedidos.imprimirEnvio(id);
  }

  /** Cancela as etiquetas pagas (fatia 8d). 202: o worker cancela; o desfecho vem no detalhe. */
  @Post('pedidos/:id/envio/cancelar')
  @AcessoLojista('envios.gerir')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  cancelarEnvio(@Param('id', ParseUUIDPipe) id: string): Promise<EnvioPainel> {
    return this.pedidos.cancelarEnvio(id);
  }
}
