import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { cobrancasFalsas } from '../../infra/banco/schema/index.js';
import { uuidV5 } from './chave-cobranca.js';
import {
  type CobrancaConsultada,
  type CobrancaCriada,
  ErroProvedorPagamento,
  type EventoWebhookPagamento,
  type NovaCobranca,
  type ProvedorPagamento,
  type StatusCobranca,
} from './provedor-pagamento.js';

/** Marca do código fictício: nenhum banco aceita, e quem lê sabe que é teste. */
export const PREFIXO_PIX_FALSO = 'PIX-DE-TESTE-NAO-PAGAR';

/**
 * Id externo e código Pix de uma cobrança falsa. Derivados da loja e da chave: a mesma chave dá
 * sempre a mesma cobrança, mesmo em duas réplicas ao mesmo tempo.
 */
export function cobrancaFalsaDaChave(
  tenantId: string,
  chaveIdempotencia: string,
  valorCentavos: number,
): { idExterno: string; pixCopiaCola: string } {
  const idExterno = `falso_${uuidV5(tenantId, chaveIdempotencia)}`;
  return { idExterno, pixCopiaCola: `${PREFIXO_PIX_FALSO}.${idExterno}.${valorCentavos}` };
}

/**
 * Provedor de pagamento de teste (docs/integracoes/pagamento-falso.md). O "provedor" é a tabela
 * cobrancas_falsas, lida e gravada numa transação própria da loja do contexto, como se fosse uma
 * chamada externa (quem chama nunca está com transação aberta). A produção recusa este adaptador
 * sem PERMITIR_ADAPTADORES_FALSOS=sim.
 */
@Injectable()
export class ProvedorPagamentoFalso implements ProvedorPagamento {
  readonly nome = 'falso';

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async criarCobranca(dados: NovaCobranca): Promise<CobrancaCriada> {
    if (!Number.isInteger(dados.valorCentavos) || dados.valorCentavos <= 0) {
      throw new ErroProvedorPagamento('valor_invalido', 'Valor da cobrança inválido.', false);
    }
    const tenantId = this.contexto.tenantIdObrigatorio();
    const nova = cobrancaFalsaDaChave(tenantId, dados.chaveIdempotencia, dados.valorCentavos);
    const linha = await this.banco.transacao(async (tx) => {
      await tx
        .insert(cobrancasFalsas)
        .values({
          tenantId,
          idExterno: nova.idExterno,
          chaveIdempotencia: dados.chaveIdempotencia,
          valorCentavos: dados.valorCentavos,
          pixCopiaCola: nova.pixCopiaCola,
        })
        .onConflictDoNothing();
      const [existente] = await tx
        .select()
        .from(cobrancasFalsas)
        .where(
          and(
            eq(cobrancasFalsas.tenantId, tenantId),
            eq(cobrancasFalsas.chaveIdempotencia, dados.chaveIdempotencia),
          ),
        );
      return existente;
    });
    if (!linha) {
      throw new ErroProvedorPagamento('indisponivel', 'Provedor falso indisponível.', true);
    }
    // Como os provedores reais: a mesma chave com outro valor é recusada, nunca reaproveitada.
    if (linha.valorCentavos !== dados.valorCentavos) {
      throw new ErroProvedorPagamento(
        'chave_reutilizada',
        'Chave de idempotência já usada com outro valor.',
        false,
      );
    }
    return {
      idExterno: linha.idExterno,
      status: statusDaLinha(linha.status),
      pixCopiaCola: linha.pixCopiaCola,
    };
  }

  async consultarCobranca(idExterno: string): Promise<CobrancaConsultada | null> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(cobrancasFalsas)
        .where(
          and(eq(cobrancasFalsas.tenantId, tenantId), eq(cobrancasFalsas.idExterno, idExterno)),
        ),
    );
    if (!linha) return null;
    return {
      idExterno: linha.idExterno,
      status: statusDaLinha(linha.status),
      valorCentavos: linha.valorCentavos,
      tenantId: linha.tenantId,
    };
  }

  /** O webhook assinado do provedor falso entra na fatia 4b; até lá, nada é aceito. */
  validarWebhook(): EventoWebhookPagamento | null {
    return null;
  }

  estornar(): Promise<void> {
    return Promise.reject(
      new ErroProvedorPagamento('nao_suportado', 'Estorno ainda não suportado.', false),
    );
  }
}

function statusDaLinha(status: string): StatusCobranca {
  if (status === 'pendente' || status === 'pago') return status;
  throw new ErroProvedorPagamento('status_desconhecido', 'Status de cobrança desconhecido.', false);
}
