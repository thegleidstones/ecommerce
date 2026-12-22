import { Injectable } from '@nestjs/common';
import { motivoDivergenciaSchema } from '@ecommerce/contratos';
import { and, eq, isNull, or } from 'drizzle-orm';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { DestinatariosLojista } from '../../infra/banco/destinatarios-lojista.service.js';
import {
  envios,
  integracoesLoja,
  outboxEventos,
  pagamentos,
  pedidos,
  tenants,
} from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { DadosJobEmailAviso, TipoAvisoLojista } from '../../infra/filas/filas.js';
import { type DesfechoEmail, venceuPrazo } from './emails-pedido.service.js';
import { EnvioPlataforma } from './envio-plataforma.service.js';
import { avisoLojista, type FatoAviso, type FatoPedido } from './modelos/avisos-lojista.js';
import { recebeAviso } from './recebe-aviso.js';

type LinhaPagamento = typeof pagamentos.$inferSelect;

/** O que o aviso conta e quando aconteceu. */
interface Ocorrido {
  fato: FatoPedido;
  em: Date | null;
}

type AvisoPronto = FatoAviso & {
  lojaNome: string;
  /** Página do painel, com a loja. */
  pagina: string;
};

/**
 * Avisos da loja ao dono e ao gerente (etapa 6, fatias 4a e 4b; decisão 0010). Relê o fato sob RLS e só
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
    const { aviso, usuarioId } = dados;
    const tipo = `aviso_${aviso}` as const;
    const chave = this.chave(dados);
    const pronto = await this.banco.transacao((tx) => this.preparar(tx, tenantId, dados));
    if (!pronto) return this.envio.ignorar(tipo, chave);
    // O papel pode ter mudado, e a pessoa pode ter saído da loja, desde o evento.
    const membro = await this.destinatarios.doAviso(tenantId, usuarioId);
    if (!membro || !recebeAviso(membro.papel, aviso)) {
      return this.envio.ignorar(tipo, chave);
    }
    const { pagina, ...conteudo } = pronto;
    return this.envio.enviar(
      tipo,
      chave,
      membro.email,
      avisoLojista({
        ...conteudo,
        plataforma: this.envio.nome,
        link: this.envio.linkDoPainel(pagina),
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
    { aviso, alvoId, eventoId }: Pick<DadosJobEmailAviso, 'aviso' | 'alvoId' | 'eventoId'>,
  ): Promise<AvisoPronto | null> {
    if (aviso === 'loja_suspensa' || aviso === 'loja_reativada') {
      return this.daLoja(tx, tenantId, aviso, eventoId);
    }
    if (aviso === 'frete_desconectado') return this.doFrete(tx, tenantId, alvoId);
    let pedidoId = alvoId;
    let pagamento: LinhaPagamento | undefined;
    let ocorrido: Ocorrido | null = null;
    if (aviso === 'etiqueta_falhou' || aviso === 'nao_entregue') {
      const [envio] = await tx
        .select({ pedidoId: envios.pedidoId, estado: envios.estado, em: envios.updatedAt })
        .from(envios)
        .where(and(eq(envios.tenantId, tenantId), eq(envios.id, alvoId)));
      if (envio?.estado !== (aviso === 'etiqueta_falhou' ? 'falhou' : 'nao_entregue')) return null;
      pedidoId = envio.pedidoId;
      ocorrido = { fato: { aviso }, em: envio.em };
    } else if (aviso !== 'pedido_pago') {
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
    if (pagamento) {
      ocorrido = this.doPagamento(aviso, pagamento, pago);
    } else if (aviso === 'pedido_pago') {
      ocorrido = (await this.dinheiroNaLoja(tx, tenantId, pedidoId, pago))
        ? { fato: { aviso: 'pedido_pago', valorCentavos: pedido.totalCentavos }, em: pedido.pagoEm }
        : null;
    }
    if (!ocorrido || venceuPrazo(ocorrido.em, Date.now())) return null;
    return {
      lojaNome: pedido.lojaNome,
      // A loja vai no link: numa aba nova, o painel não sabe qual está aberta.
      pagina: `/pedidos/detalhe?id=${pedidoId}&loja=${tenantId}`,
      numero: pedido.numero,
      fato: ocorrido.fato,
    };
  }

  /**
   * Null: a loja já mudou de estado de novo, o evento não é dela ou passou do prazo. A data vem do
   * evento: a reativação não fica gravada na loja.
   */
  private async daLoja(
    tx: Transacao,
    tenantId: string,
    aviso: 'loja_suspensa' | 'loja_reativada',
    eventoId: string,
  ): Promise<AvisoPronto | null> {
    const [loja] = await tx
      .select({ nome: tenants.nome, status: tenants.status, em: outboxEventos.criadoEm })
      .from(outboxEventos)
      .innerJoin(tenants, eq(tenants.id, outboxEventos.tenantId))
      .where(and(eq(outboxEventos.tenantId, tenantId), eq(outboxEventos.id, eventoId)));
    if (loja?.status !== (aviso === 'loja_suspensa' ? 'suspensa' : 'ativa')) return null;
    if (venceuPrazo(loja.em, Date.now())) return null;
    return {
      lojaNome: loja.nome,
      pagina: `/pedidos?loja=${tenantId}`,
      numero: null,
      fato: { aviso },
    };
  }

  /** Null: a integração não é da loja, já foi reconectada ou o fato passou do prazo. */
  private async doFrete(
    tx: Transacao,
    tenantId: string,
    integracaoId: string,
  ): Promise<AvisoPronto | null> {
    const [integracao] = await tx
      .select({ em: integracoesLoja.testadaEm, lojaNome: tenants.nome })
      .from(integracoesLoja)
      .innerJoin(tenants, eq(tenants.id, integracoesLoja.tenantId))
      .where(
        and(
          eq(integracoesLoja.tenantId, tenantId),
          eq(integracoesLoja.id, integracaoId),
          eq(integracoesLoja.erroCodigo, 'reautorizar'),
        ),
      );
    if (!integracao || venceuPrazo(integracao.em, Date.now())) return null;
    return {
      lojaNome: integracao.lojaNome,
      pagina: `/integracoes?loja=${tenantId}`,
      numero: null,
      fato: { aviso: 'frete_desconectado' },
    };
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
      case 'etiqueta_falhou':
      case 'nao_entregue':
      case 'frete_desconectado':
      case 'loja_suspensa':
      case 'loja_reativada':
        return null;
      case 'estorno_falhou':
        // Estornado por outro caminho: não há o que devolver. Contestação aberta: o painel não
        // deixa tentar de novo, e ela tem o próprio aviso.
        if (pagamento.estornoEstado !== 'falhou' || pagamento.status !== 'aprovado') return null;
        if (pagamento.contestacao === 'aberta') return null;
        return { fato: { aviso, valorCentavos }, em: pagamento.updatedAt };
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
