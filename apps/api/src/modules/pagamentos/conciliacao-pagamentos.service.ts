import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { ConfirmacaoPagamentoService } from './confirmacao-pagamento.service.js';
import {
  type CobrancaConsultada,
  ErroProvedorPagamento,
  type ProvedorPagamento,
} from './provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/** Itens por página pedidos ao provedor (o máximo do Asaas). */
export const PAGINA_CONCILIACAO = 100;

/**
 * Cobrança pendente de pedido encerrado (expirado ou cancelado) há mais que isto é sobra: a
 * reconsulta da expiração já olhou por 2 h, e a conciliação a apaga no provedor.
 */
export const SOBRA_APOS_MS = 2 * 60 * 60_000;

/** Validade da trava da loja no Redis: uma rodada nunca passa disto (teto de páginas). */
export const TRAVA_CONCILIACAO_MS = 30 * 60_000;

/** Solta a trava só se ainda for desta rodada (o token confere). */
const SOLTAR_TRAVA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;
/** Renova a trava só se ainda for desta rodada (revisão da 6a, B6). */
const RENOVAR_TRAVA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end return 0`;
/** A cada quantas cobranças a trava é renovada. */
const RENOVAR_A_CADA = 50;

/** Contagem por ação da rodada: vai para o log, sem ids nem dado pessoal. */
export type ContagemConciliacao = Record<string, number>;

export type ResultadoConciliacao =
  | { situacao: 'concluida'; cobrancas: number; truncada: boolean; acoes: ContagemConciliacao }
  /** Outra rodada da mesma loja e provedor em andamento (outra réplica). */
  | { situacao: 'em_andamento' }
  /** A loja não tem (mais) integração com o provedor, ou ele não vale neste ambiente. */
  | { situacao: 'sem_provedor' };

interface PagamentoDaChave {
  id: string;
  provedor: string;
  idExterno: string | null;
  status: string;
  contestacao: string | null;
  pedidoStatus: string;
  pedidoEncerradoEm: Date | null;
}

/**
 * Conciliação diária com o provedor de pagamento (etapa 5, fatia 6a; decisão 0008). Roda no job
 * `conciliar-loja`, na loja do contexto (executarJobDaLoja):
 *   1. Trava a loja e o provedor no Redis (duas réplicas não conciliam a mesma loja ao mesmo tempo).
 *   2. Fora de transação, lista no provedor as cobranças criadas na janela (CONCILIACAO_JANELA_DIAS),
 *      todas as páginas antes de agir (apagar uma cobrança muda os deslocamentos da listagem), até
 *      CONCILIACAO_MAX_PAGINAS.
 *   3. Para cada cobrança, acha o pagamento da loja pela chave (a referência) e compara:
 *      - sem pagamento com a chave nesta loja: ignora (outra loja na mesma conta);
 *      - pagamento com o id externo nulo: adota o id da cobrança e segue;
 *      - pagamento com outro id (duplicata da mesma chave): pendente, apaga no provedor; paga, só
 *        conta (não há onde gravar dois ids);
 *      - pendente no provedor, pagamento pendente de pedido encerrado há mais de 2 h: apaga a
 *        sobra no provedor e, apagada, o pagamento fica `cancelado` (já paga: confirma);
 *      - paga no provedor, pagamento cancelado ou recusado: só conta (voltar a aprovado pode colidir
 *        com outra cobrança viva do pedido; risco aceito, registrado na decisão 0008);
 *      - o resto (pago, estornado, contestado) segue o ConfirmacaoPagamentoService.aplicarConsultada,
 *        o mesmo caminho do webhook e da reconsulta.
 * Cada cobrança numa transação curta com o pagamento travado; chamadas ao provedor fora dela. Erro
 * do provedor sobe e a fila repete a loja (tudo é idempotente).
 */
@Injectable()
export class ConciliacaoPagamentosService {
  private readonly logger = new Logger(ConciliacaoPagamentosService.name);

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly provedores: ResolvedorProvedorPagamento,
    private readonly confirmacao: ConfirmacaoPagamentoService,
  ) {}

  async conciliarLoja(nomeProvedor: string, agora = new Date()): Promise<ResultadoConciliacao> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const provedor = await this.provedores.daLoja(tenantId, nomeProvedor);
    if (!provedor) return { situacao: 'sem_provedor' };

    const chaveTrava = chaveRedisDaLoja(tenantId, 'conciliacao-trava', provedor.nome);
    const token = randomUUID();
    const travou = await this.redis.set(chaveTrava, token, 'PX', TRAVA_CONCILIACAO_MS, 'NX');
    if (travou !== 'OK') return { situacao: 'em_andamento' };
    const renovar = () =>
      this.redis
        .eval(RENOVAR_TRAVA, 1, chaveTrava, token, String(TRAVA_CONCILIACAO_MS))
        .catch(() => undefined);
    try {
      const { cobrancas, truncada } = await this.listar(provedor, agora, renovar);
      const acoes: ContagemConciliacao = {};
      // Erro de uma cobrança não para as outras (revisão da 6a, A1): cada uma é tentada, e no fim
      // o primeiro erro repetível sobe para a fila repetir a loja (tudo é idempotente). Erro não
      // repetível (o provedor recusou de vez) só conta e vai ao log.
      let repetivel: Error | null = null;
      for (const [i, cobranca] of cobrancas.entries()) {
        if (i > 0 && i % RENOVAR_A_CADA === 0) await renovar();
        let acao: string;
        try {
          acao = await this.conciliarCobranca(tenantId, provedor, cobranca, agora);
        } catch (erro) {
          const definitivo = erro instanceof ErroProvedorPagamento && !erro.repetivel;
          acao = definitivo ? 'erro_definitivo' : 'erro';
          if (!definitivo)
            repetivel ??= erro instanceof Error ? erro : new Error('erro desconhecido');
          this.logger.warn(
            { provedor: provedor.nome, erro: erro instanceof Error ? erro.name : 'desconhecido' },
            'conciliação de uma cobrança falhou',
          );
        }
        acoes[acao] = (acoes[acao] ?? 0) + 1;
      }
      if (repetivel) {
        this.logger.warn({ provedor: provedor.nome, acoes }, 'conciliação da loja com erros');
        throw repetivel;
      }
      if (truncada) {
        this.logger.warn({ provedor: provedor.nome }, 'conciliação parou no teto de páginas');
      }
      // Só contagens: nada de ids externos em massa nem dado pessoal.
      this.logger.log(
        { provedor: provedor.nome, cobrancas: cobrancas.length, truncada, acoes },
        'conciliação da loja concluída',
      );
      return { situacao: 'concluida', cobrancas: cobrancas.length, truncada, acoes };
    } finally {
      await this.redis.eval(SOLTAR_TRAVA, 1, chaveTrava, token).catch(() => undefined);
    }
  }

  /** Todas as páginas da janela, até o teto; só cobranças da loja (o adaptador confere a conta). */
  private async listar(
    provedor: ProvedorPagamento,
    agora: Date,
    renovar: () => Promise<unknown>,
  ): Promise<{ cobrancas: CobrancaConsultada[]; truncada: boolean }> {
    const criadasDesde = new Date(
      agora.getTime() - this.config.CONCILIACAO_JANELA_DIAS * 86_400_000,
    );
    const vistas = new Map<string, CobrancaConsultada>();
    let offset = 0;
    for (let pagina = 0; pagina < this.config.CONCILIACAO_MAX_PAGINAS; pagina++) {
      if (pagina > 0) await renovar();
      const { cobrancas, temMais } = await provedor.listarCobrancas({
        criadasDesde,
        offset,
        limite: PAGINA_CONCILIACAO,
      });
      for (const cobranca of cobrancas) vistas.set(cobranca.idExterno, cobranca);
      if (!temMais) return { cobrancas: [...vistas.values()], truncada: false };
      offset += PAGINA_CONCILIACAO;
    }
    return { cobrancas: [...vistas.values()], truncada: true };
  }

  /** Compara uma cobrança com o pagamento da chave e devolve a ação (para a contagem). */
  private async conciliarCobranca(
    tenantId: string,
    provedor: ProvedorPagamento,
    cobranca: CobrancaConsultada,
    agora: Date,
  ): Promise<string> {
    // O adaptador já devolve só a loja da integração: o isolamento real é a busca da chave na loja
    // do contexto (cobranças de outra loja na mesma conta caem em `sem_pagamento`).
    if (cobranca.tenantId !== tenantId) return 'outra_loja';
    let pagamento = await this.pagamentoDaChave(tenantId, cobranca.chaveIdempotencia);
    if (!pagamento) return 'sem_pagamento';
    if (pagamento.provedor !== provedor.nome) return 'outro_provedor';

    if (pagamento.idExterno === null) {
      // Cobrança apagada no provedor não é adotada (revisão da 6a, M2): a viva da mesma chave
      // viraria "duplicata" e seria apagada.
      if (cobranca.status === 'cancelado') return 'id_nao_adotado';
      pagamento = await this.adotarId(tenantId, pagamento.id, cobranca.idExterno);
      if (!pagamento) return 'id_nao_adotado';
    }

    if (pagamento.idExterno !== cobranca.idExterno) {
      // Duplicata: a mesma chave gerou outra cobrança no provedor.
      if (cobranca.status === 'pendente') {
        const desfecho = await provedor.cancelarCobranca(cobranca.idExterno);
        if (desfecho !== 'ja_paga') return 'duplicata_cancelada';
        this.logger.warn({ pagamentoId: pagamento.id }, 'cobrança duplicada paga no provedor');
        return 'duplicata_paga';
      }
      if (cobranca.status === 'pago' || cobranca.status === 'contestado') {
        this.logger.warn({ pagamentoId: pagamento.id }, 'cobrança duplicada paga no provedor');
        return 'duplicata_paga';
      }
      return 'duplicata_encerrada';
    }

    if (pagamento.contestacao === 'aberta') {
      // A listagem pode ter ficado velha enquanto a rodada corria (revisão da 6a, M1): com a
      // contestação aberta, o desfecho só sai de uma consulta feita agora.
      return this.confirmacao.confirmarCobranca(tenantId, provedor.nome, cobranca.idExterno);
    }
    if (cobranca.status === 'pendente') {
      return this.tratarPendente(tenantId, provedor, pagamento, cobranca, agora);
    }
    if (
      cobranca.status === 'pago' &&
      (pagamento.status === 'cancelado' || pagamento.status === 'recusado')
    ) {
      this.logger.warn({ pagamentoId: pagamento.id }, 'cobrança paga de pagamento encerrado');
      return 'pago_encerrado';
    }
    return this.confirmacao.aplicarConsultada(tenantId, provedor.nome, cobranca);
  }

  /**
   * Pendente no provedor: sobra de pedido encerrado há mais de 2 h é apagada; o pagamento passa a
   * `cancelado` só com o provedor confirmando. Paga no meio do caminho: segue a confirmação.
   */
  private async tratarPendente(
    tenantId: string,
    provedor: ProvedorPagamento,
    pagamento: PagamentoDaChave,
    cobranca: CobrancaConsultada,
    agora: Date,
  ): Promise<string> {
    const encerrado =
      (pagamento.pedidoStatus === 'expirado' || pagamento.pedidoStatus === 'cancelado') &&
      pagamento.pedidoEncerradoEm !== null &&
      pagamento.pedidoEncerradoEm.getTime() + SOBRA_APOS_MS <= agora.getTime();
    if (pagamento.status === 'cancelado' || pagamento.status === 'recusado') {
      // O pagamento já foi encerrado aqui, mas a cobrança segue pagável no provedor (um
      // cancelamento anterior falhou; revisão da 6a, B3): apaga a sobra.
      const desfecho = await provedor.cancelarCobranca(cobranca.idExterno);
      if (desfecho === 'ja_paga') return 'pago_encerrado';
      return desfecho === 'inexistente' ? 'sobra_inexistente' : 'sobra_cancelada';
    }
    if (pagamento.status !== 'pendente' || !encerrado) return 'pendente';
    const desfecho = await provedor.cancelarCobranca(cobranca.idExterno);
    if (desfecho === 'ja_paga') {
      return this.confirmacao.confirmarCobranca(tenantId, provedor.nome, cobranca.idExterno);
    }
    if (desfecho === 'inexistente') return 'sobra_inexistente';
    await this.banco.transacao((tx) =>
      tx
        .update(pagamentos)
        .set({ status: 'cancelado' })
        .where(
          and(
            eq(pagamentos.tenantId, tenantId),
            eq(pagamentos.id, pagamento.id),
            eq(pagamentos.status, 'pendente'),
          ),
        ),
    );
    return 'sobra_cancelada';
  }

  private async pagamentoDaChave(
    tenantId: string,
    chave: string,
  ): Promise<PagamentoDaChave | null> {
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select({
          id: pagamentos.id,
          provedor: pagamentos.provedor,
          idExterno: pagamentos.idExterno,
          status: pagamentos.status,
          contestacao: pagamentos.contestacao,
          pedidoStatus: pedidos.status,
          pedidoEncerradoEm: pedidos.encerradoEm,
        })
        .from(pagamentos)
        .innerJoin(
          pedidos,
          and(eq(pedidos.tenantId, pagamentos.tenantId), eq(pedidos.id, pagamentos.pedidoId)),
        )
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.chaveIdempotencia, chave))),
    );
    return linha ?? null;
  }

  /**
   * Grava o id da cobrança no pagamento que ainda não o tem (a resposta do provedor se perdeu na
   * criação). Só se nenhum outro pagamento da loja já tiver o mesmo id. Devolve o pagamento relido.
   */
  private async adotarId(
    tenantId: string,
    pagamentoId: string,
    idExterno: string,
  ): Promise<PagamentoDaChave | null> {
    return this.banco.transacao(async (tx) => {
      await tx
        .update(pagamentos)
        .set({ idExterno })
        .where(
          and(
            eq(pagamentos.tenantId, tenantId),
            eq(pagamentos.id, pagamentoId),
            isNull(pagamentos.idExterno),
            sql`not exists (select 1 from pagamentos p2 where p2.tenant_id = ${tenantId}
              and p2.provedor = pagamentos.provedor and p2.id_externo = ${idExterno})`,
          ),
        );
      const [linha] = await tx
        .select({
          id: pagamentos.id,
          provedor: pagamentos.provedor,
          idExterno: pagamentos.idExterno,
          status: pagamentos.status,
          contestacao: pagamentos.contestacao,
          pedidoStatus: pedidos.status,
          pedidoEncerradoEm: pedidos.encerradoEm,
        })
        .from(pagamentos)
        .innerJoin(
          pedidos,
          and(eq(pedidos.tenantId, pagamentos.tenantId), eq(pedidos.id, pagamentos.pedidoId)),
        )
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamentoId)));
      return linha && linha.idExterno !== null ? linha : null;
    });
  }
}
