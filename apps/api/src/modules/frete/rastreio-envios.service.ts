import { Injectable, Logger } from '@nestjs/common';
import {
  type EstadoEnvio,
  estadoEnvioSchema,
  type EstadoEtiqueta,
  estadoEtiquetaSchema,
} from '@ecommerce/contratos';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { envioEtiquetas, envios } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { registrarFatoEnvio } from './fato-envio.js';
import { codigosDaSituacao, estadoPelasEtiquetas, estadoPelaSituacao, POSTADAS } from './envios.js';
import { ErroProvedorFrete, type SituacaoEtiqueta } from './provedor-frete.js';
import { ResolvedorProvedorFrete } from './resolvedor-provedor-frete.js';

/** Compra e cancelamento em andamento ficam com o EnviosService; entregue e cancelado são finais. */
const RASTREAVEIS: readonly EstadoEnvio[] = [
  'comprado',
  'gerado',
  'postado',
  'nao_entregue',
  'falhou',
];

/** `ignorado`: nada a rastrear. Senão, o estado em que o envio ficou. */
export type DesfechoRastreio = 'ignorado' | EstadoEnvio;

/**
 * Rastreio dos envios (etapa 5, fatia 8e; decisão 0009), no worker: pelo aviso do provedor
 * (EnvioRastreioConsumidor) ou pela varredura diária. O aviso nunca é confiado: vale o que a
 * consulta responde, e o estado só avança. Nada é comprado aqui, então dispensa a trava do Redis:
 * basta o envio travado na gravação.
 */
@Injectable()
export class RastreioEnviosService {
  private readonly logger = new Logger(RastreioEnviosService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly resolvedor: ResolvedorProvedorFrete,
  ) {}

  /**
   * Consulta as etiquetas do envio e grava o que mudou. Erro repetível do provedor (tempo, 5xx,
   * 429) sobe e a fila tenta de novo; integração desconectada ou recusa definitiva não muda nada (a
   * varredura volta no dia seguinte).
   */
  async rastrear(envioId: string): Promise<DesfechoRastreio> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const lido = await this.ler(tenantId, envioId);
    if (!lido) return 'ignorado';
    const situacoes = await this.consultar(tenantId, envioId, lido);
    return this.gravar(tenantId, envioId, situacoes);
  }

  private async ler(tenantId: string, envioId: string) {
    return this.banco.transacao(async (tx) => {
      // Marcado antes da consulta: envio que o provedor não responde vai para o fim da fila da
      // varredura em vez de segurar a vez dos outros da loja.
      const [envio] = await tx
        .update(envios)
        .set({ rastreadoEm: sql`now()` })
        .where(
          and(
            eq(envios.tenantId, tenantId),
            eq(envios.id, envioId),
            inArray(envios.estado, [...RASTREAVEIS]),
          ),
        )
        .returning({ provedor: envios.provedor });
      if (!envio) return null;
      const etiquetas = await tx
        .select({
          id: envioEtiquetas.id,
          idExterno: envioEtiquetas.idExterno,
          estado: envioEtiquetas.estado,
        })
        .from(envioEtiquetas)
        .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.envioId, envioId)));
      return {
        provedor: envio.provedor,
        etiquetas: etiquetas.flatMap((e) =>
          e.idExterno && e.estado !== 'entregue' && e.estado !== 'cancelada'
            ? [{ id: e.id, idExterno: e.idExterno }]
            : [],
        ),
      };
    });
  }

  /** Situação por etiqueta, fora de transação. A que o provedor recusa fica de fora. */
  private async consultar(
    tenantId: string,
    envioId: string,
    { provedor, etiquetas }: { provedor: string; etiquetas: { id: string; idExterno: string }[] },
  ): Promise<Map<string, SituacaoEtiqueta>> {
    const situacoes = new Map<string, SituacaoEtiqueta>();
    const ops = (await this.resolvedor.doProvedor(tenantId, provedor))?.etiquetas;
    if (!ops) {
      this.logger.warn({ envioId, codigo: 'provedor_indisponivel' }, 'rastreio sem provedor');
      return situacoes;
    }
    for (const etiqueta of etiquetas) {
      try {
        situacoes.set(etiqueta.id, await ops.consultar(etiqueta.idExterno));
      } catch (erro) {
        if (!(erro instanceof ErroProvedorFrete) || erro.repetivel) throw erro;
        this.logger.warn({ envioId, codigo: erro.codigo }, 'rastreio recusado pelo provedor');
        // A credencial é a mesma para as outras etiquetas.
        if (erro.codigo === 'credenciais_invalidas') break;
      }
    }
    return situacoes;
  }

  private async gravar(
    tenantId: string,
    envioId: string,
    situacoes: ReadonlyMap<string, SituacaoEtiqueta>,
  ): Promise<DesfechoRastreio> {
    return this.banco.transacao(async (tx) => {
      const doEnvio = and(eq(envios.tenantId, tenantId), eq(envios.id, envioId));
      // Relido com o envio travado: a compra, o cancelamento ou outro aviso pode ter passado antes.
      const [envio] = await tx
        .select({ estado: envios.estado, pedidoId: envios.pedidoId, provedor: envios.provedor })
        .from(envios)
        .where(doEnvio)
        .for('update');
      const anterior = envio ? estadoEnvioSchema.parse(envio.estado) : null;
      if (!envio || !anterior || !RASTREAVEIS.includes(anterior)) return 'ignorado';

      const etiquetas = await tx
        .select({ id: envioEtiquetas.id, estado: envioEtiquetas.estado })
        .from(envioEtiquetas)
        .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.envioId, envioId)));
      const estados: EstadoEtiqueta[] = [];
      let canceladaAgora = false;
      for (const etiqueta of etiquetas) {
        const atual = estadoEtiquetaSchema.parse(etiqueta.estado);
        const situacao = situacoes.get(etiqueta.id);
        const estado = situacao ? estadoPelaSituacao(atual, situacao) : atual;
        estados.push(estado);
        if (estado === 'cancelada' && atual !== 'cancelada') canceladaAgora = true;
        if (!situacao) continue;
        const valores = {
          ...(estado !== atual ? { estado } : {}),
          ...codigosDaSituacao(situacao),
        };
        if (Object.keys(valores).length === 0) continue;
        await tx
          .update(envioEtiquetas)
          .set(valores)
          .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.id, etiqueta.id)));
      }

      // `falhou` espera o lojista (tentar de novo ou cancelar): só as etiquetas avançam. Sem nenhuma
      // consulta que valha, nada se conclui.
      if (anterior === 'falhou' || situacoes.size === 0) return anterior;
      let novo = estadoPelasEtiquetas(estados);
      // Um volume cancelado fora da plataforma: o pedido não vai completo, e o código fica até o fim.
      // Sem nenhum postado, o envio falha e o lojista cancela e compra de novo.
      const incompleto = novo !== 'cancelado' && estados.includes('cancelada');
      if (incompleto && !estados.some((e) => POSTADAS.includes(e))) novo = 'falhou';
      if (novo === anterior && !canceladaAgora) return novo;
      const erroCodigo = incompleto ? 'etiqueta_cancelada' : null;
      await tx.update(envios).set({ estado: novo, erroCodigo }).where(doEnvio);
      if (novo !== anterior) {
        await registrarFatoEnvio(tx, {
          tenantId,
          envioId,
          pedidoId: envio.pedidoId,
          estado: novo,
          canceladaPorFora: incompleto,
        });
      }
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: novo === anterior ? 'envio.etiqueta_cancelada' : `envio.${novo}`,
        alvo: `pedido:${envio.pedidoId}`,
        dados: {
          provedor: envio.provedor,
          status_anterior: anterior,
          status_novo: novo,
          ...(erroCodigo ? { motivo: erroCodigo } : {}),
        },
      });
      return novo;
    });
  }
}
