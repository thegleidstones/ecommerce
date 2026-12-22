import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { membrosLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import {
  type DadosJobEmailAviso,
  type DadosJobEvento,
  FILA_EMAILS,
  idJobEmailAviso,
  TAREFA_ENVIAR_EMAIL_AVISO,
  type TipoAvisoLojista,
} from '../../infra/filas/filas.js';
import { EVENTO_ENVIO_FALHOU, EVENTO_ENVIO_NAO_ENTREGUE } from '../frete/envios.js';
import { EVENTO_INTEGRACAO_REAUTORIZAR } from '../frete/renovacao-frete.service.js';
import { EVENTO_PAGAMENTO_CONTESTADO } from '../pagamentos/confirmacao-pagamento.service.js';
import { EVENTO_LOJA_REATIVADA, EVENTO_LOJA_SUSPENSA } from '../master-lojas/eventos-loja.js';
import {
  EVENTO_CONTESTACAO_ENCERRADA,
  EVENTO_ESTORNO_FALHOU,
  EVENTO_PAGAMENTO_ESTORNADO,
} from '../pagamentos/estorno-pagamento.js';
import { recebeAviso } from './recebe-aviso.js';

/** O agregado do evento é o alvo do aviso. */
const AVISO_DO_EVENTO = new Map<string, TipoAvisoLojista>([
  ['pedido.pago', 'pedido_pago'],
  ['pagamento.divergente', 'pagamento_divergente'],
  [EVENTO_PAGAMENTO_CONTESTADO, 'contestacao_aberta'],
  [EVENTO_CONTESTACAO_ENCERRADA, 'contestacao_encerrada'],
  [EVENTO_PAGAMENTO_ESTORNADO, 'estornado_fora'],
  [EVENTO_ESTORNO_FALHOU, 'estorno_falhou'],
  [EVENTO_ENVIO_FALHOU, 'etiqueta_falhou'],
  [EVENTO_ENVIO_NAO_ENTREGUE, 'nao_entregue'],
  [EVENTO_INTEGRACAO_REAUTORIZAR, 'frete_desconectado'],
  [EVENTO_LOJA_SUSPENSA, 'loja_suspensa'],
  [EVENTO_LOJA_REATIVADA, 'loja_reativada'],
]);

/** Null: o evento não gera aviso. O estorno pedido pelo painel não gera: foi o dono quem pediu. */
export function avisoDoEvento({
  tipo,
  dados,
}: Pick<DadosJobEvento, 'tipo' | 'dados'>): TipoAvisoLojista | null {
  if (tipo === EVENTO_PAGAMENTO_ESTORNADO && dados.origem !== 'provedor') return null;
  return AVISO_DO_EVENTO.get(tipo) ?? null;
}

/**
 * Enfileira os avisos da loja (etapa 6, fatias 4a a 4c): um job por membro que pode recebê-los, só com
 * ids. Assim ninguém vê o endereço dos outros, e a falha de um não repete o envio aos demais. A loja
 * vem do contexto do job, nunca dos dados.
 */
@Injectable()
export class EmailAvisoConsumidor implements ConsumidorEvento {
  readonly nome = 'email-aviso';
  readonly tipos: readonly string[] = [...AVISO_DO_EVENTO.keys()];

  constructor(
    @Inject(FILA_EMAILS) private readonly fila: Queue,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    const aviso = avisoDoEvento(evento);
    if (!aviso) return;
    const tenantId = this.contexto.tenantIdObrigatorio();
    const membros = await this.banco.transacao((tx) =>
      tx
        .select({
          usuarioId: membrosLoja.usuarioId,
          papel: membrosLoja.papel,
          avisarPedidoPago: membrosLoja.avisarPedidoPago,
        })
        .from(membrosLoja)
        .where(eq(membrosLoja.tenantId, tenantId)),
    );
    for (const { usuarioId, papel, avisarPedidoPago } of membros) {
      if (!recebeAviso(papel, aviso)) continue;
      // O único que dá para desligar: os avisos de problema sempre saem.
      if (aviso === 'pedido_pago' && !avisarPedidoPago) continue;
      const dados: DadosJobEmailAviso = {
        tenantId,
        eventoId: evento.eventoId,
        usuarioId,
        aviso,
        alvoId: evento.agregadoId,
      };
      // Id determinístico: se um `add` falhar, a repetição do evento não duplica os anteriores.
      await this.fila.add(TAREFA_ENVIAR_EMAIL_AVISO, dados, { jobId: idJobEmailAviso(dados) });
    }
  }
}
