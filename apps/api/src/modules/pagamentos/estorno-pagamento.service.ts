import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { EstornoConflito } from '@ecommerce/contratos';
import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { pagamentos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import {
  concluirEstorno,
  EVENTO_ESTORNO_FALHOU,
  EVENTO_ESTORNO_SOLICITADO,
} from './estorno-pagamento.js';
import {
  type CobrancaConsultada,
  type DesfechoEstorno,
  ErroProvedorPagamento,
} from './provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/** Código gravado em estorno_erro_codigo e na auditoria: só identificador curto. */
const CODIGO = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Tempo sem confirmação depois do qual a reconsulta conclui ou marca a falha (o mesmo da função
 * estornos_a_reconsultar): cobre as repetições da fila `eventos` antes de qualquer conclusão.
 */
export const ESPERA_CONFIRMACAO_ESTORNO_MS = 15 * 60_000;

/**
 * Trava do estorno de um pagamento no Redis (revisão da 5a, I3): uma chamada ao provedor por vez,
 * mesmo com o evento entregue duas vezes ou a reconsulta ao mesmo tempo em outra réplica. Maior que
 * o timeout do provedor com folga; vence sozinha se o worker cair.
 */
export const VALIDADE_TRAVA_ESTORNO_MS = 2 * 60_000;
const SCRIPT_SOLTAR =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

export type DesfechoEstornoPagamento = 'ignorado' | 'solicitado' | 'concluido' | 'falhou';

const MENSAGENS: Record<EstornoConflito['motivo'], string> = {
  nao_estornavel: 'Este pagamento não pode ser devolvido.',
  estorno_em_andamento: 'A devolução deste pagamento já foi solicitada.',
};

const conflito = (motivo: EstornoConflito['motivo']) =>
  new ConflictException({ mensagem: MENSAGENS[motivo], motivo } satisfies EstornoConflito);

/** O que decide se um pagamento pode ser estornado. */
interface EstadoEstornavel {
  status: string;
  idExterno: string | null;
  divergencia: string | null;
  estornoEstado: string | null;
  /** Contestação aberta (chargeback; fatia 6a): o provedor decide, o dono não estorna. */
  contestacao: string | null;
}

/**
 * Estorno de pagamentos divergentes (etapa 5, fatia 5a; decisão 0008). O dinheiro entrou e o
 * pedido não pôde ser pago: o dono devolve o total ao comprador.
 *   - `solicitar` (API, rota do dono): numa transação, trava o pagamento, confere se é estornável e
 *     grava o estorno `solicitado`, o evento `pagamento.estorno_solicitado` e a auditoria.
 *   - `processar` (worker, consumidor do evento): fora de transação, pede o estorno ao provedor do
 *     pagamento e consulta a cobrança; grava o desfecho guardado pelo estado.
 *   - `reconsultar` (worker, varredura da expiração): estorno sem confirmação há 15 min.
 * A confirmação pelo webhook (`PAYMENT_REFUNDED`) passa pelo ConfirmacaoPagamentoService.
 * Nenhum dado do comprador entra em evento, log ou erro.
 */
@Injectable()
export class EstornoPagamentoService {
  private readonly logger = new Logger(EstornoPagamentoService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly provedores: ResolvedorProvedorPagamento,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Divergente, com o dinheiro dentro e sem estorno em andamento ou concluído (sem o provedor). */
  static estadoEstornavel(pagamento: EstadoEstornavel): boolean {
    return (
      pagamento.divergencia !== null &&
      pagamento.status === 'aprovado' &&
      pagamento.idExterno !== null &&
      (pagamento.estornoEstado === null || pagamento.estornoEstado === 'falhou') &&
      pagamento.contestacao !== 'aberta'
    );
  }

  /** O provedor do pagamento ainda pode ser montado na loja (integração existe e vale aqui). */
  async provedorDisponivel(tenantId: string, provedor: string): Promise<boolean> {
    return (await this.provedores.daLoja(tenantId, provedor)) !== null;
  }

  /**
   * Pede o estorno (rota do dono). 404 se o pagamento não é do pedido na loja; 409
   * `estorno_em_andamento` com um estorno já solicitado; 409 `nao_estornavel` se não é divergente,
   * já foi devolvido ou o provedor não está mais disponível. O provedor é conferido antes da
   * transação (lê a integração) e o estado de novo dentro dela, com o pagamento travado.
   */
  async solicitar(pedidoId: string, pagamentoId: string): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const doPagamento = and(
      eq(pagamentos.tenantId, tenantId),
      eq(pagamentos.pedidoId, pedidoId),
      eq(pagamentos.id, pagamentoId),
    );
    const [atual] = await this.banco.transacao((tx) =>
      tx.select({ provedor: pagamentos.provedor }).from(pagamentos).where(doPagamento),
    );
    if (!atual) throw new NotFoundException();
    const disponivel = await this.provedorDisponivel(tenantId, atual.provedor);

    await this.banco.transacao(async (tx) => {
      const [pagamento] = await tx
        .select({
          status: pagamentos.status,
          provedor: pagamentos.provedor,
          idExterno: pagamentos.idExterno,
          divergencia: pagamentos.divergencia,
          estornoEstado: pagamentos.estornoEstado,
          contestacao: pagamentos.contestacao,
        })
        .from(pagamentos)
        .where(doPagamento)
        .for('update');
      if (!pagamento) throw new NotFoundException();
      if (pagamento.estornoEstado === 'solicitado') throw conflito('estorno_em_andamento');
      if (!EstornoPagamentoService.estadoEstornavel(pagamento) || !disponivel) {
        throw conflito('nao_estornavel');
      }
      const [gravado] = await tx
        .update(pagamentos)
        .set({
          estornoEstado: 'solicitado',
          estornoSolicitadoEm: sql`now()`,
          estornoErroCodigo: null,
        })
        .where(doPagamento)
        .returning({ marca: sql<string>`${pagamentos.estornoSolicitadoEm}::text` });
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: EVENTO_ESTORNO_SOLICITADO,
        agregadoId: pagamentoId,
        // A marca (instante do pedido) faz um evento antigo não atender um pedido novo (I3).
        dados: { pagamentoId, marca: gravado!.marca },
        // Uma por pedido de estorno: tentar de novo depois de `falhou` gera outro evento.
        chaveIdempotencia: `${EVENTO_ESTORNO_SOLICITADO}:${pagamentoId}:${gravado!.marca}`,
      });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'pagamento.estorno_solicitado',
        alvo: `pagamento:${pagamentoId}`,
        dados: {
          provedor: pagamento.provedor,
          motivo: pagamento.divergencia,
          status_anterior: pagamento.estornoEstado,
        },
      });
    });
  }

  /**
   * Consumidor de `pagamento.estorno_solicitado` (worker). Só age com o estorno `solicitado`.
   * Chama o provedor gravado no pagamento fora de transação, com a chave `estorno:<pagamentoId>`.
   * `ja_estornado`, ou a consulta já estornada: conclui. Senão, espera o webhook ou a reconsulta.
   * Erro não repetível do provedor (ou provedor indisponível): `falhou` com o código. Erro
   * repetível sobe e a fila repete (o adaptador consulta antes de pedir de novo). `marca`: o
   * instante do pedido de estorno que o evento atende; de outro pedido, ignora. A chamada ao
   * provedor roda com a trava do pagamento no Redis; sem ela, erro repetível.
   */
  async processar(pagamentoId: string, marca?: string): Promise<DesfechoEstornoPagamento> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.comTrava(tenantId, pagamentoId, () =>
      this.processarTravado(tenantId, pagamentoId, marca),
    );
  }

  private async processarTravado(
    tenantId: string,
    pagamentoId: string,
    marca: string | undefined,
  ): Promise<DesfechoEstornoPagamento> {
    const pagamento = await this.lerSolicitado(tenantId, pagamentoId);
    if (!pagamento || (marca !== undefined && pagamento.marca !== marca)) return 'ignorado';

    const provedor = await this.provedores.daLoja(tenantId, pagamento.provedor);
    if (!provedor) return this.falhar(tenantId, pagamentoId, 'provedor_indisponivel');

    let desfecho: DesfechoEstorno;
    try {
      desfecho = await provedor.estornar({
        idExterno: pagamento.idExterno,
        chaveCobranca: pagamento.chaveIdempotencia,
        valorCentavos: pagamento.valorCentavos,
        chaveIdempotencia: `estorno:${pagamentoId}`,
      });
    } catch (erro) {
      if (erro instanceof ErroProvedorPagamento && !erro.repetivel) {
        return this.falhar(tenantId, pagamentoId, erro.codigo);
      }
      throw erro;
    }
    if (desfecho === 'ja_estornado') return this.concluir(tenantId, pagamentoId);

    let consultada: CobrancaConsultada | null;
    try {
      consultada = await provedor.consultarCobranca(pagamento.idExterno);
    } catch (erro) {
      // O estorno já foi pedido: a confirmação vem pelo webhook ou pela reconsulta.
      this.logger.warn(
        { pagamentoId, erro: erro instanceof Error ? erro.name : 'desconhecido' },
        'consulta depois do estorno falhou: fica para a confirmação',
      );
      return 'solicitado';
    }
    if (this.estornada(consultada, pagamento)) return this.concluir(tenantId, pagamentoId);
    return 'solicitado';
  }

  /**
   * Rede de segurança (worker): estorno `solicitado` há mais de 15 min sem confirmação (webhook
   * perdido). Estornada no provedor: conclui. Paga sem estorno em andamento (o pedido se perdeu, ou
   * o provedor o recusou depois): `falhou` com `estorno_nao_confirmado`, e o dono pode tentar de
   * novo (o adaptador consulta antes de pedir outro). Sem saber se há estorno em andamento
   * (`estornoEmAndamento` null), não marca a falha. Sem o provedor na loja: `falhou` com
   * `provedor_indisponivel`. Erro do provedor sobe e a fila repete.
   */
  async reconsultar(pagamentoId: string): Promise<DesfechoEstornoPagamento> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.comTrava(tenantId, pagamentoId, () =>
      this.reconsultarTravado(tenantId, pagamentoId),
    );
  }

  private async reconsultarTravado(
    tenantId: string,
    pagamentoId: string,
  ): Promise<DesfechoEstornoPagamento> {
    const pagamento = await this.lerSolicitado(tenantId, pagamentoId);
    if (
      !pagamento ||
      pagamento.estornoSolicitadoEm.getTime() + ESPERA_CONFIRMACAO_ESTORNO_MS > Date.now()
    ) {
      return 'ignorado';
    }
    const provedor = await this.provedores.daLoja(tenantId, pagamento.provedor);
    if (!provedor) return this.falhar(tenantId, pagamentoId, 'provedor_indisponivel');
    const consultada = await provedor.consultarCobranca(pagamento.idExterno);
    if (this.estornada(consultada, pagamento)) return this.concluir(tenantId, pagamentoId);
    if (
      consultada &&
      consultada.chaveIdempotencia === pagamento.chaveIdempotencia &&
      consultada.status === 'pago' &&
      consultada.estornoEmAndamento === false
    ) {
      return this.falhar(tenantId, pagamentoId, 'estorno_nao_confirmado');
    }
    return 'solicitado';
  }

  /**
   * Roda `fn` com a trava do estorno do pagamento (chave com a loja). Sem a trava, outro worker está
   * no mesmo estorno: erro repetível, e a fila tenta de novo depois.
   */
  private async comTrava<T>(
    tenantId: string,
    pagamentoId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const trava = chaveRedisDaLoja(tenantId, 'estorno-trava', pagamentoId);
    const dono = randomUUID();
    if ((await this.redis.set(trava, dono, 'PX', VALIDADE_TRAVA_ESTORNO_MS, 'NX')) !== 'OK') {
      throw new ErroProvedorPagamento(
        'estorno_concorrente',
        'Outro processo está tratando o estorno deste pagamento.',
        true,
      );
    }
    try {
      return await fn();
    } finally {
      await this.redis
        .eval(SCRIPT_SOLTAR, 1, trava, dono)
        .catch((erro: unknown) =>
          this.logger.warn(
            { pagamentoId, erro: erro instanceof Error ? erro.name : 'desconhecido' },
            'trava do estorno não solta',
          ),
        );
    }
  }

  private estornada(
    consultada: CobrancaConsultada | null,
    pagamento: { chaveIdempotencia: string },
  ): boolean {
    return (
      consultada?.status === 'estornado' &&
      consultada.chaveIdempotencia === pagamento.chaveIdempotencia
    );
  }

  private async lerSolicitado(tenantId: string, pagamentoId: string) {
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select({
          provedor: pagamentos.provedor,
          idExterno: pagamentos.idExterno,
          chaveIdempotencia: pagamentos.chaveIdempotencia,
          // O estorno é total, do que o provedor recebeu (fatia 5b).
          valorCentavos: sql<number>`coalesce(${pagamentos.valorRecebidoCentavos}, ${pagamentos.valorCentavos})`,
          estornoEstado: pagamentos.estornoEstado,
          estornoSolicitadoEm: pagamentos.estornoSolicitadoEm,
          marca: sql<string | null>`${pagamentos.estornoSolicitadoEm}::text`,
        })
        .from(pagamentos)
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamentoId))),
    );
    if (
      !linha ||
      linha.estornoEstado !== 'solicitado' ||
      !linha.idExterno ||
      !linha.estornoSolicitadoEm
    ) {
      return null;
    }
    return {
      ...linha,
      idExterno: linha.idExterno,
      estornoSolicitadoEm: linha.estornoSolicitadoEm,
    };
  }

  private async concluir(tenantId: string, pagamentoId: string): Promise<DesfechoEstornoPagamento> {
    const concluido = await this.banco.transacao((tx) =>
      concluirEstorno(tx, autorDoContexto(this.contexto.atual()), tenantId, pagamentoId),
    );
    return concluido ? 'concluido' : 'ignorado';
  }

  /** Grava a falha só se o estorno ainda está `solicitado` (código normalizado, nunca texto). */
  private async falhar(
    tenantId: string,
    pagamentoId: string,
    codigoRecebido: string,
  ): Promise<DesfechoEstornoPagamento> {
    const codigo = CODIGO.test(codigoRecebido) ? codigoRecebido : 'erro_desconhecido';
    this.logger.warn({ pagamentoId, codigo }, 'estorno falhou');
    return this.banco.transacao(async (tx) => {
      const [falhou] = await tx
        .update(pagamentos)
        .set({ estornoEstado: 'falhou', estornoErroCodigo: codigo })
        .where(
          and(
            eq(pagamentos.tenantId, tenantId),
            eq(pagamentos.id, pagamentoId),
            eq(pagamentos.estornoEstado, 'solicitado'),
          ),
        )
        .returning({
          provedor: pagamentos.provedor,
          pedidoId: pagamentos.pedidoId,
          marca: sql<string>`${pagamentos.estornoSolicitadoEm}::text`,
        });
      if (!falhou) return 'ignorado';
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: EVENTO_ESTORNO_FALHOU,
        agregadoId: pagamentoId,
        dados: { pagamentoId, pedidoId: falhou.pedidoId },
        // Uma por pedido de estorno: tentar de novo e falhar gera outro evento.
        chaveIdempotencia: `${EVENTO_ESTORNO_FALHOU}:${pagamentoId}:${falhou.marca}`,
      });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'pagamento.estorno_falhou',
        alvo: `pagamento:${pagamentoId}`,
        dados: { provedor: falhou.provedor, motivo: codigo },
      });
      return 'falhou';
    });
  }
}
