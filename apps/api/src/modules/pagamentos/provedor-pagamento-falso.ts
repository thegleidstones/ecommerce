import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { subchave } from '../../infra/auth/subchave.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { cobrancasFalsas } from '../../infra/banco/schema/index.js';
import { uuidV5 } from './chave-cobranca.js';
import {
  type CobrancaConsultada,
  type CobrancaCriada,
  type ConsultaListagemCobrancas,
  type DesfechoCancelamento,
  type DesfechoEstorno,
  ErroProvedorPagamento,
  type EstornoPagamento,
  type EventoWebhookPagamento,
  type NovaCobranca,
  type PaginaCobrancas,
  type ProvedorPagamento,
  type StatusCobranca,
} from './provedor-pagamento.js';

/** Marca do código fictício: nenhum banco aceita, e quem lê sabe que é teste. */
export const PREFIXO_PIX_FALSO = 'PIX-DE-TESTE-NAO-PAGAR';

/** Cabeçalho da assinatura do webhook falso: `t=<unix>,v1=<hex do HMAC-SHA256>`. */
export const CABECALHO_ASSINATURA_FALSO = 'x-pagamento-falso-assinatura';
/** Diferença aceita entre o carimbo e o relógio de quem recebe, nos dois sentidos. */
export const JANELA_WEBHOOK_FALSO_S = 5 * 60;
/** Evento do outbox que pede ao worker o envio do webhook (simulação; fatia 4b). */
export const EVENTO_WEBHOOK_FALSO_PENDENTE = 'pagamento_falso.webhook_pendente';

const ASSINATURA = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;

/** Corpo do webhook falso: só ids. Nada nele é confiado sem consultarCobranca. */
export const corpoWebhookFalsoSchema = z.strictObject({
  eventoId: z.uuid(),
  idExterno: z
    .string()
    .regex(/^falso_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
});
export type CorpoWebhookFalso = z.infer<typeof corpoWebhookFalsoSchema>;

/** Chave própria do webhook falso, derivada da CHAVE_HMAC (nunca a mesma dos limites). */
export function chaveWebhookFalso(chaveHmac: string): Buffer {
  return subchave(Buffer.from(chaveHmac, 'base64'), 'pagamento-falso-webhook');
}

/** HMAC de `<carimbo>.<loja>.<corpo>`: a loja do caminho entra na assinatura (reenviar para outra loja falha). */
const hmac = (chave: Buffer, carimbo: number, tenantId: string, corpo: Buffer) =>
  createHmac('sha256', chave).update(`${carimbo}.${tenantId}.`).update(corpo).digest();

/** Valor do cabeçalho de assinatura para o corpo exato que vai na requisição. */
export function assinarWebhookFalso(
  chave: Buffer,
  tenantId: string,
  corpo: Buffer,
  agora = Date.now(),
): string {
  const carimbo = Math.floor(agora / 1000);
  return `t=${carimbo},v1=${hmac(chave, carimbo, tenantId, corpo).toString('hex')}`;
}

/**
 * Evento normalizado, ou null se o cabeçalho falta ou está malformado, o carimbo está fora da janela,
 * o HMAC não confere ou o corpo não segue o schema. Função pura (o relógio entra por parâmetro).
 */
export function validarWebhookFalso(
  chave: Buffer,
  tenantId: string,
  cabecalhos: Readonly<Record<string, string | string[] | undefined>>,
  corpoBruto: Buffer,
  agora = Date.now(),
): EventoWebhookPagamento | null {
  const valor = cabecalhos[CABECALHO_ASSINATURA_FALSO];
  if (typeof valor !== 'string') return null;
  const partes = ASSINATURA.exec(valor);
  if (!partes) return null;
  const carimbo = Number(partes[1]);
  if (Math.abs(Math.floor(agora / 1000) - carimbo) > JANELA_WEBHOOK_FALSO_S) return null;
  const recebida = Buffer.from(partes[2]!, 'hex');
  const esperada = hmac(chave, carimbo, tenantId, corpoBruto);
  if (recebida.length !== esperada.length || !timingSafeEqual(recebida, esperada)) return null;
  let json: unknown;
  try {
    json = JSON.parse(corpoBruto.toString('utf8'));
  } catch {
    return null;
  }
  const corpo = corpoWebhookFalsoSchema.safeParse(json);
  if (!corpo.success) return null;
  return { eventoExternoId: corpo.data.eventoId, idExterno: corpo.data.idExterno };
}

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
 * chamada externa (quem chama nunca está com transação aberta). Cada loja o liga em Integrações
 * (sem credencial); a FabricaPagamentoFalso o recusa em produção sem PERMITIR_ADAPTADORES_FALSOS=sim.
 */
@Injectable()
export class ProvedorPagamentoFalso implements ProvedorPagamento {
  readonly nome = 'falso';
  private readonly chaveWebhook: Buffer | null;

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    @Inject(CONFIGURACAO) config: Pick<Configuracao, 'CHAVE_HMAC'>,
  ) {
    this.chaveWebhook = config.CHAVE_HMAC ? chaveWebhookFalso(config.CHAVE_HMAC) : null;
  }

  /** Sem credencial: a conexão sempre funciona. */
  testarConexao(): Promise<void> {
    return Promise.resolve();
  }

  /**
   * O cliente da cobrança é ignorado: o falso não guarda dado pessoal. Cartão (etapa 5, fatia 4a):
   * sem página de pagamento nem código; a loja paga pelo botão de teste (simularPagamento). O
   * código fictício fica só na tabela.
   */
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
      pixCopiaCola: dados.metodo === 'pix' ? linha.pixCopiaCola : null,
      urlPagamento: null,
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
    return linha ? paraConsultada(linha) : null;
  }

  /**
   * Cobranças da loja do contexto criadas desde `criadasDesde`, em páginas (conciliação diária;
   * etapa 5, fatia 6a). Ordem estável (criação, id), como a de um provedor real.
   */
  async listarCobrancas(consulta: ConsultaListagemCobrancas): Promise<PaginaCobrancas> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const limite = Math.min(Math.max(Math.trunc(consulta.limite), 1), 100);
    const linhas = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(cobrancasFalsas)
        .where(
          and(
            eq(cobrancasFalsas.tenantId, tenantId),
            gte(cobrancasFalsas.createdAt, consulta.criadasDesde),
          ),
        )
        .orderBy(asc(cobrancasFalsas.createdAt), asc(cobrancasFalsas.id))
        .offset(Math.max(Math.trunc(consulta.offset), 0))
        .limit(limite + 1),
    );
    return {
      cobrancas: linhas.slice(0, limite).map(paraConsultada),
      temMais: linhas.length > limite,
    };
  }

  /**
   * Cancela a cobrança pendente (etapa 5, fatia 4a). Já cancelada: `cancelada` de novo
   * (idempotente); paga: `ja_paga`; fora da loja do contexto: `inexistente`.
   */
  async cancelarCobranca(idExterno: string): Promise<DesfechoCancelamento> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const daCobranca = and(
        eq(cobrancasFalsas.tenantId, tenantId),
        eq(cobrancasFalsas.idExterno, idExterno),
      );
      const [cancelada] = await tx
        .update(cobrancasFalsas)
        .set({ status: 'cancelado' })
        .where(and(daCobranca, eq(cobrancasFalsas.status, 'pendente')))
        .returning({ id: cobrancasFalsas.id });
      if (cancelada) return 'cancelada';
      const [linha] = await tx
        .select({ status: cobrancasFalsas.status })
        .from(cobrancasFalsas)
        .where(daCobranca);
      if (!linha) return 'inexistente';
      return linha.status === 'pago' ? 'ja_paga' : 'cancelada';
    });
  }

  /** Webhook assinado com a subchave da CHAVE_HMAC; sem a chave, nada é aceito. */
  validarWebhook(
    cabecalhos: Readonly<Record<string, string | string[] | undefined>>,
    corpoBruto: Buffer,
    tenantId: string,
  ): EventoWebhookPagamento | null {
    if (!this.chaveWebhook) return null;
    return validarWebhookFalso(this.chaveWebhook, tenantId, cabecalhos, corpoBruto);
  }

  /** Cabeçalho de assinatura para o corpo exato do webhook (worker, WebhookFalsoConsumidor). */
  assinarWebhook(tenantId: string, corpo: Buffer): string {
    if (!this.chaveWebhook) throw new Error('CHAVE_HMAC não configurada.');
    return assinarWebhookFalso(this.chaveWebhook, tenantId, corpo);
  }

  /**
   * O "comprador paga" a cobrança (só o falso, fora da interface; fatia 4b). Numa transação da loja
   * do contexto marca a cobrança como paga e grava o pedido de envio do webhook no outbox. Já paga:
   * nada muda e nenhum evento novo é gravado (idempotente). false se a cobrança não existe na loja
   * ou não está pendente.
   */
  simularPagamento(idExterno: string): Promise<boolean> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const [paga] = await tx
        .update(cobrancasFalsas)
        .set({ status: 'pago', pagoEm: sql`now()` })
        .where(
          and(
            eq(cobrancasFalsas.tenantId, tenantId),
            eq(cobrancasFalsas.idExterno, idExterno),
            eq(cobrancasFalsas.status, 'pendente'),
          ),
        )
        .returning({ id: cobrancasFalsas.id });
      if (!paga) return false;
      const corpo: CorpoWebhookFalso = { idExterno, eventoId: randomUUID() };
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: EVENTO_WEBHOOK_FALSO_PENDENTE,
        agregadoId: paga.id,
        dados: corpo,
        chaveIdempotencia: `${EVENTO_WEBHOOK_FALSO_PENDENTE}:${idExterno}`,
      });
      return true;
    });
  }

  /**
   * Estorno imediato (etapa 5, fatia 5a): a cobrança paga passa a `estornado` e devolve
   * `solicitado` (quem chama confirma pela consulta, como nos provedores reais). Já estornada:
   * `ja_estornado`. De outra loja, de outra chave ou não paga: erro não repetível.
   */
  async estornar(dados: EstornoPagamento): Promise<DesfechoEstorno> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const daCobranca = and(
        eq(cobrancasFalsas.tenantId, tenantId),
        eq(cobrancasFalsas.idExterno, dados.idExterno),
        eq(cobrancasFalsas.chaveIdempotencia, dados.chaveCobranca),
      );
      const [estornada] = await tx
        .update(cobrancasFalsas)
        .set({ status: 'estornado' })
        .where(and(daCobranca, eq(cobrancasFalsas.status, 'pago')))
        .returning({ id: cobrancasFalsas.id });
      if (estornada) return 'solicitado';
      const [linha] = await tx
        .select({ status: cobrancasFalsas.status })
        .from(cobrancasFalsas)
        .where(daCobranca);
      if (!linha) {
        throw new ErroProvedorPagamento(
          'cobranca_inexistente',
          'Cobrança não encontrada no provedor falso.',
          false,
        );
      }
      if (linha.status === 'estornado') return 'ja_estornado';
      throw new ErroProvedorPagamento('nao_estornavel', 'A cobrança não está paga.', false);
    });
  }
}

function paraConsultada(linha: typeof cobrancasFalsas.$inferSelect): CobrancaConsultada {
  return {
    idExterno: linha.idExterno,
    status: statusDaLinha(linha.status),
    valorCentavos: linha.valorCentavos,
    tenantId: linha.tenantId,
    chaveIdempotencia: linha.chaveIdempotencia,
    // O estorno do falso é imediato: nunca fica em andamento.
    estornoEmAndamento: false,
  };
}

function statusDaLinha(status: string): StatusCobranca {
  if (status === 'pendente' || status === 'pago' || status === 'cancelado') return status;
  if (status === 'estornado') return status;
  throw new ErroProvedorPagamento('status_desconhecido', 'Status de cobrança desconhecido.', false);
}
