import { Injectable } from '@nestjs/common';
import { lojistaPode, motivoDivergenciaSchema } from '@ecommerce/contratos';
import { and, eq, isNull, or } from 'drizzle-orm';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { DestinatariosLojista } from '../../infra/banco/destinatarios-lojista.service.js';
import { pagamentos, pedidos, tenants } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { DadosJobEmailAviso, TipoAvisoLojista } from '../../infra/filas/filas.js';
import { type DesfechoEmail, venceuPrazo } from './emails-pedido.service.js';
import { EnvioPlataforma } from './envio-plataforma.service.js';
import { avisoLojista, type FatoAviso } from './modelos/avisos-lojista.js';

type LinhaPagamento = typeof pagamentos.$inferSelect;

/** O que o aviso conta e quando aconteceu. */
interface Ocorrido {
  fato: FatoAviso;
  em: Date | null;
}

interface AvisoPronto {
  lojaNome: string;
  pedidoId: string;
  numero: number;
  fato: FatoAviso;
}

/**
 * Avisos da loja ao dono e ao gerente (etapa 6, fatia 4a; decisão 0010). Relê o fato sob RLS e só
 * envia se ele ainda vale e tem até 12 h. A chave de idempotência é o evento com a pessoa.
 */
@Injectable()
export class EmailsAvisoService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly destinatarios: DestinatariosLojista,
    private readonly contexto: ContextoRequisicao,
    private readonly envio: EnvioPlataforma,
  ) {}

  async enviar(dados: Omit<DadosJobEmailAviso, 'tenantId'>): Promise<DesfechoEmail> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const { aviso, alvoId, usuarioId } = dados;
    const tipo = `aviso_${aviso}` as const;
    const chave = this.chave(dados);
    const pronto = await this.banco.transacao((tx) => this.preparar(tx, tenantId, aviso, alvoId));
    if (!pronto) return this.envio.ignorar(tipo, chave);
    // O papel pode ter mudado, e a pessoa pode ter saído da loja, desde o evento.
    const membro = await this.destinatarios.doAviso(tenantId, usuarioId);
    if (!membro || !lojistaPode(membro.papel, 'avisos.receber')) {
      return this.envio.ignorar(tipo, chave);
    }
    return this.envio.enviar(
      tipo,
      chave,
      membro.email,
      avisoLojista({
        plataforma: this.envio.nome,
        lojaNome: pronto.lojaNome,
        numero: pronto.numero,
        // A loja vai no link: numa aba nova, o painel não sabe qual está aberta.
        link: this.envio.linkDoPainel(`/pedidos/detalhe?id=${pronto.pedidoId}&loja=${tenantId}`),
        fato: pronto.fato,
      }),
    );
  }

  desistir(dados: Omit<DadosJobEmailAviso, 'tenantId'>, codigo: string): void {
    this.envio.desistir(`aviso_${dados.aviso}`, this.chave(dados), codigo);
  }

  private chave({
    eventoId,
    usuarioId,
  }: Pick<DadosJobEmailAviso, 'eventoId' | 'usuarioId'>): string {
    return `${eventoId}_${usuarioId}`;
  }

  /** Null: o alvo não é da loja, o fato não vale mais ou passou do prazo. */
  private async preparar(
    tx: Transacao,
    tenantId: string,
    aviso: TipoAvisoLojista,
    alvoId: string,
  ): Promise<AvisoPronto | null> {
    let pedidoId = alvoId;
    let pagamento: LinhaPagamento | undefined;
    if (aviso !== 'pedido_pago') {
      [pagamento] = await tx
        .select()
        .from(pagamentos)
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, alvoId)));
      if (!pagamento) return null;
      pedidoId = pagamento.pedidoId;
    }
    const [pedido] = await tx
      .select({
        numero: pedidos.numero,
        status: pedidos.status,
        pagoEm: pedidos.pagoEm,
        totalCentavos: pedidos.totalCentavos,
        lojaNome: tenants.nome,
      })
      .from(pedidos)
      .innerJoin(tenants, eq(tenants.id, pedidos.tenantId))
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)));
    if (!pedido) return null;

    const pago = pedido.status === 'pago';
    let ocorrido: Ocorrido | null;
    if (pagamento) {
      ocorrido = this.doPagamento(aviso, pagamento, pago);
    } else {
      ocorrido = (await this.dinheiroNaLoja(tx, tenantId, pedidoId, pago))
        ? { fato: { aviso: 'pedido_pago', valorCentavos: pedido.totalCentavos }, em: pedido.pagoEm }
        : null;
    }
    if (!ocorrido || venceuPrazo(ocorrido.em, Date.now())) return null;
    return { lojaNome: pedido.lojaNome, pedidoId, numero: pedido.numero, fato: ocorrido.fato };
  }

  /**
   * O estorno no provedor e a contestação não mudam o pedido, que continua `pago`: sem olhar o
   * pagamento, um aviso atrasado mandaria separar os produtos com o dinheiro já devolvido.
   */
  private async dinheiroNaLoja(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
    pedidoPago: boolean,
  ): Promise<boolean> {
    if (!pedidoPago) return false;
    const [valido] = await tx
      .select({ id: pagamentos.id })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.pedidoId, pedidoId),
          eq(pagamentos.status, 'aprovado'),
          isNull(pagamentos.divergencia),
          or(isNull(pagamentos.contestacao), eq(pagamentos.contestacao, 'ganha')),
        ),
      )
      .limit(1);
    return valido !== undefined;
  }

  /** Null: a condição do aviso deixou de valer. */
  private doPagamento(
    aviso: TipoAvisoLojista,
    pagamento: LinhaPagamento,
    pedidoPago: boolean,
  ): Ocorrido | null {
    const valorCentavos = pagamento.valorRecebidoCentavos ?? pagamento.valorCentavos;
    switch (aviso) {
      case 'pedido_pago':
        return null;
      case 'pagamento_divergente':
        // `estornado`: o dinheiro já voltou, pelo painel ou no provedor.
        if (!pagamento.divergencia || pagamento.status === 'estornado') return null;
        return {
          fato: {
            aviso,
            motivo: motivoDivergenciaSchema.parse(pagamento.divergencia),
            cobradoCentavos: pagamento.valorCentavos,
            valorCentavos,
          },
          em: pagamento.divergenteEm,
        };
      case 'contestacao_aberta':
        if (pagamento.contestacao !== 'aberta') return null;
        return { fato: { aviso, valorCentavos }, em: pagamento.contestacaoEm };
      case 'contestacao_encerrada':
        if (pagamento.contestacao !== 'ganha' && pagamento.contestacao !== 'perdida') return null;
        // Ganha e depois estornada: o texto diria que o pagamento continua valendo.
        if (pagamento.contestacao === 'ganha' && pagamento.status !== 'aprovado') return null;
        return {
          fato: { aviso, desfecho: pagamento.contestacao, valorCentavos },
          em: pagamento.contestacaoEncerradaEm,
        };
      case 'estornado_fora':
        if (!pagamento.estornadoForaEm) return null;
        return { fato: { aviso, valorCentavos, pedidoPago }, em: pagamento.estornadoForaEm };
    }
  }
}
