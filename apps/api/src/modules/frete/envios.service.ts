import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  type CompraEnvioEntrada,
  type DocumentoEnvio,
  type EnvioPainel,
  enderecoEntregaSchema,
  type EstadoEnvio,
  estadoEnvioSchema,
  type EstadoEtiqueta,
  estadoEtiquetaSchema,
  urlRastreio,
} from '@ecommerce/contratos';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import {
  envioEtiquetas,
  envios,
  freteLoja,
  pagamentos,
  pedidoItens,
  pedidos,
} from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { registrarFatoEnvio } from './fato-envio.js';
import {
  codigosDaSituacao,
  conflitoEnvio,
  estadoPelasEtiquetas,
  estadoPelaSituacao,
  EVENTO_ENVIO_CANCELAMENTO,
  EVENTO_ENVIO_SOLICITADO,
  COMPROMETIDAS,
  GERADAS,
  PAGAS,
  POSTADAS,
} from './envios.js';
import { freteDoPedidoSchema, type VolumeFrete, volumeFreteSchema } from './frete-do-pedido.js';
import {
  type DadosEtiqueta,
  ErroProvedorFrete,
  type OpcaoCotada,
  type OperacoesEtiqueta,
} from './provedor-frete.js';
import { ResolvedorProvedorFrete } from './resolvedor-provedor-frete.js';

/** Código gravado em erro_codigo e na auditoria: só identificador curto. */
const CODIGO = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Tempo sem conclusão depois do qual a varredura reconsulta o provedor e conclui ou marca a falha
 * (o mesmo da função envios_a_reconsultar): cobre as repetições da fila `eventos`.
 */
export const ESPERA_CONFIRMACAO_ENVIO_MS = 15 * 60_000;

/**
 * Trava do envio no Redis: um processo por vez fala com o provedor sobre as etiquetas de um envio,
 * mesmo com o evento entregue duas vezes ou a varredura ao mesmo tempo em outra réplica. Maior que
 * as chamadas de um volume com folga; vence sozinha se o worker cair.
 */
export const VALIDADE_TRAVA_ENVIO_MS = 2 * 60_000;
const SCRIPT_SOLTAR =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
const SCRIPT_RENOVAR =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0";

/** Renova a trava do envio; falha (erro repetível) se ela já é de outro processo. */
type Renovar = () => Promise<void>;

export type DesfechoEnvio =
  'ignorado' | 'solicitado' | 'gerado' | 'cancelado' | 'falhou' | 'voltou';

/** Serviço e volumes escolhidos para a compra: da foto do pedido ou de uma cotação nova. */
interface Escolha {
  servicoId: string;
  nome: string;
  transportadora: string | null;
  volumes: VolumeFrete[];
}

/** O que a rota precisa de uma cotação nova (só na API, com os tetos da loja). */
export type CotarDeNovo = () => Promise<OpcaoCotada[]>;

/** Envios que ainda podem ter etiqueta a imprimir. */
const IMPRIMIVEIS: readonly EstadoEnvio[] = ['gerado', 'postado', 'nao_entregue'];

/** Envios que já saíram da loja. */
const ENVIADOS: readonly EstadoEnvio[] = ['postado', 'entregue', 'nao_entregue'];

/** Mais volumes que isso num envio: o serviço não serve para a etiqueta. */
export const MAX_VOLUMES_ENVIO = 100;

/** O serviço cotado gera etiqueta: tem volumes, até o teto. */
export const servicoGeraEtiqueta = (opcao: Pick<OpcaoCotada, 'volumes'>): boolean =>
  opcao.volumes.length > 0 && opcao.volumes.length <= MAX_VOLUMES_ENVIO;

const volumesSchema = z.array(volumeFreteSchema).min(1).max(MAX_VOLUMES_ENVIO);

const mesmoDocumento = (
  envio: { documentoTipo: string; nfeChave: string | null },
  documento: DocumentoEnvio,
) =>
  envio.documentoTipo === documento.tipo &&
  envio.nfeChave === (documento.tipo === 'nfe' ? documento.chave : null);

/**
 * Etiqueta de envio dos pedidos (etapa 5, fatia 8d; decisão 0009), no padrão do estorno:
 *   - `solicitar` e `cancelar` (API, rotas com `envios.gerir`): numa transação, com o pedido e o
 *     envio travados, conferem o estado e gravam o envio, o evento do outbox e a auditoria.
 *   - `processar` e `processarCancelamento` (worker, consumidores dos eventos): fora de transação,
 *     com a trava do envio no Redis, falam com o provedor uma etiqueta por vez. Nunca compram sem
 *     consultar antes: resposta perdida não compra de novo.
 *   - `reconsultar` (worker, varredura): compra ou cancelamento sem conclusão há 15 min.
 * Dados pessoais (comprador e remetente) só vão ao provedor: o evento leva o id e a marca, a
 * auditoria e o log só códigos.
 */
@Injectable()
export class EnviosService {
  private readonly logger = new Logger(EnviosService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly resolvedor: ResolvedorProvedorFrete,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Operações de etiqueta do frete ativo da loja; null se não há frete ativo ou ele não gera. */
  async operacoes(
    tenantId: string,
    provedor?: string,
  ): Promise<{ nome: string; etiquetas: OperacoesEtiqueta | null } | null> {
    const ativo = await this.resolvedor.daLoja(tenantId);
    if (!ativo || (provedor !== undefined && ativo.adaptador.nome !== provedor)) return null;
    return { nome: ativo.adaptador.nome, etiquetas: ativo.adaptador.etiquetas ?? null };
  }

  /**
   * Pagamento do pedido estornado (por fora ou pelo painel) ou com contestação aberta: o dinheiro
   * pode voltar, então a etiqueta espera. Pagamentos divergentes (outras tentativas, devolvidas à
   * parte) não contam.
   */
  async pendenciaPagamento(tx: Transacao, tenantId: string, pedidoId: string): Promise<boolean> {
    const [linha] = await tx
      .select({ id: pagamentos.id })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.pedidoId, pedidoId),
          sql`(${pagamentos.contestacao} = 'aberta'
            or (${pagamentos.divergencia} is null and ${pagamentos.status} = 'estornado'))`,
        ),
      )
      .limit(1);
    return linha !== undefined;
  }

  /**
   * O que no envio impede cancelar o pedido (etapa 5, fatia 9a), ou null. `ja_enviado`: a
   * transportadora já recebeu o pacote ou um dos volumes. `etiqueta_ativa`: compra ou cancelamento em
   * andamento, ou etiqueta no provedor. `falhou` sem etiqueta no provedor não impede.
   */
  async impedeCancelarPedido(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
  ): Promise<ImpedimentoDoEnvio | null> {
    return impedimentoDoEnvio(await this.vigente(tx, tenantId, pedidoId));
  }

  /**
   * O mesmo que `impedeCancelarPedido`, para quem vai cancelar o pedido agora e já o travou (sem
   * isso, uma compra nova poderia entrar no meio): trava o envio e, sem impedimento, encerra o que
   * tinha falhado sem etiqueta no provedor.
   */
  async conferirParaCancelarPedido(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
  ): Promise<ImpedimentoDoEnvio | null> {
    const atual = await this.vigente(tx, tenantId, pedidoId, true);
    const impedimento = impedimentoDoEnvio(atual);
    if (atual && !impedimento) {
      await tx
        .update(envios)
        .set({ estado: 'cancelado' })
        .where(and(eq(envios.tenantId, tenantId), eq(envios.id, atual.id)));
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'envio.cancelado',
        alvo: `pedido:${pedidoId}`,
        dados: { provedor: atual.provedor, status_anterior: 'falhou', status_novo: 'cancelado' },
      });
    }
    return impedimento;
  }

  /** Envio do pedido para o painel: o vigente ou, sem ele, o último cancelado. */
  async doPedido(tx: Transacao, tenantId: string, pedidoId: string): Promise<EnvioPainel | null> {
    const [envio] = await tx
      .select()
      .from(envios)
      .where(and(eq(envios.tenantId, tenantId), eq(envios.pedidoId, pedidoId)))
      .orderBy(sql`(${envios.estado} <> 'cancelado') desc`, desc(envios.createdAt))
      .limit(1);
    if (!envio) return null;
    const etiquetas = await tx
      .select()
      .from(envioEtiquetas)
      .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.envioId, envio.id)))
      .orderBy(asc(envioEtiquetas.volume));
    return {
      id: envio.id,
      estado: estadoEnvioSchema.parse(envio.estado),
      servicoId: envio.servicoId,
      nome: envio.nome,
      transportadora: envio.transportadora,
      documento: {
        tipo: envio.documentoTipo === 'nfe' ? 'nfe' : 'declaracao',
        finalChave: envio.nfeChave ? envio.nfeChave.slice(-4) : null,
      },
      erroCodigo: envio.erroCodigo,
      etiquetas: etiquetas.map((e) => ({
        volume: e.volume,
        estado: estadoEtiquetaSchema.parse(e.estado),
        rastreio: e.rastreio,
        urlRastreio: e.rastreio ? urlRastreio(e.rastreio) : null,
        protocolo: e.protocolo,
      })),
      solicitadoEm: envio.solicitadoEm.toISOString(),
    };
  }

  /**
   * Pede a compra das etiquetas (rota com `envios.gerir`). Serviço e volumes vêm da foto do frete do
   * pedido quando ela serve (provedor da integração ativa, sem contingência); senão, `servicoId` é
   * obrigatório e `cotarDeNovo` traz os volumes. Envio que falhou com etiquetas pagas é retomado (o
   * worker consulta antes de comprar); sem etiqueta paga, é trocado por um novo. 404 se o pedido não
   * é da loja; 409 com o motivo (envioConflitoSchema).
   */
  async solicitar(
    pedidoId: string,
    entrada: CompraEnvioEntrada,
    cotarDeNovo: CotarDeNovo,
  ): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const previo = await this.banco.transacao(async (tx) => {
      const [pedido] = await tx
        .select({ status: pedidos.status, frete: pedidos.frete })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)));
      if (!pedido) return null;
      return { pedido, envio: await this.vigente(tx, tenantId, pedidoId) };
    });
    if (!previo) throw new NotFoundException();
    // Conflitos que dispensam a ida ao provedor; tudo é conferido de novo na transação.
    if (previo.pedido.status !== 'pago') throw conflitoEnvio('nao_pago');
    if (previo.envio) this.conferirRepeticao(previo.envio, entrada);
    const ativo = await this.operacoes(tenantId);
    if (!ativo) throw conflitoEnvio('frete_indisponivel');
    if (!ativo.etiquetas) throw conflitoEnvio('sem_etiqueta');

    let escolha: Escolha | null = null;
    if (!previo.envio?.comprometidas) {
      const foto = freteDoPedidoSchema.safeParse(previo.pedido.frete);
      const fotoServe =
        foto.success &&
        foto.data.provedor === ativo.nome &&
        !foto.data.contingencia &&
        foto.data.volumes.length > 0;
      if (fotoServe && (!entrada.servicoId || entrada.servicoId === foto.data.servicoId)) {
        escolha = foto.data;
      } else if (!entrada.servicoId) {
        throw conflitoEnvio('servico_obrigatorio');
      } else {
        const opcao = (await cotarDeNovo()).find((o) => o.id === entrada.servicoId);
        if (!opcao || !servicoGeraEtiqueta(opcao)) throw conflitoEnvio('servico_indisponivel');
        escolha = { ...opcao, servicoId: opcao.id };
      }
      escolha = { ...escolha, volumes: volumesSchema.parse(escolha.volumes) };
    }

    await this.banco.transacao(async (tx) => {
      const [pedido] = await tx
        .select({ status: pedidos.status })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)))
        .for('update');
      if (!pedido) throw new NotFoundException();
      if (pedido.status !== 'pago') throw conflitoEnvio('nao_pago');
      if (await this.pendenciaPagamento(tx, tenantId, pedidoId)) {
        throw conflitoEnvio('pendencia_pagamento');
      }
      const atual = await this.vigente(tx, tenantId, pedidoId, true);
      const autor = autorDoContexto(this.contexto.atual());
      if (atual) {
        this.conferirRepeticao(atual, entrada);
        if (atual.comprometidas > 0) {
          // Retoma o mesmo envio: etiqueta já no provedor (paga ou talvez paga) é consultada antes,
          // e a paga não é comprada de novo.
          const [gravado] = await tx
            .update(envios)
            .set({ estado: 'solicitado', solicitadoEm: sql`now()`, erroCodigo: null })
            .where(and(eq(envios.tenantId, tenantId), eq(envios.id, atual.id)))
            .returning({ marca: sql<string>`${envios.solicitadoEm}::text` });
          await this.registrarSolicitacao(tx, tenantId, atual.id, gravado!.marca);
          await registrarAuditoriaLoja(tx, autor, tenantId, {
            acao: 'envio.solicitado',
            alvo: `pedido:${pedidoId}`,
            dados: {
              provedor: atual.provedor,
              documento_tipo: atual.documentoTipo,
              status_anterior: 'falhou',
              total: atual.etiquetas,
            },
          });
          return;
        }
        // Falhou sem etiqueta no provedor (ou só com canceladas): dá lugar a um envio novo
        // (documento e serviço podem mudar).
        await tx
          .update(envios)
          .set({ estado: 'cancelado' })
          .where(and(eq(envios.tenantId, tenantId), eq(envios.id, atual.id)));
      }
      // A leitura prévia viu etiquetas pagas que a transação não vê: outro pedido mudou o envio.
      if (!escolha) throw conflitoEnvio('envio_em_andamento');
      const [criado] = await tx
        .insert(envios)
        .values({
          tenantId,
          pedidoId,
          provedor: ativo.nome,
          servicoId: escolha.servicoId,
          nome: escolha.nome,
          transportadora: escolha.transportadora,
          volumes: escolha.volumes,
          documentoTipo: entrada.documento.tipo,
          nfeChave: entrada.documento.tipo === 'nfe' ? entrada.documento.chave : null,
          estado: 'solicitado',
          solicitadoEm: sql`now()`,
        })
        .returning({ id: envios.id, marca: sql<string>`${envios.solicitadoEm}::text` });
      await tx
        .insert(envioEtiquetas)
        .values(escolha.volumes.map((_, volume) => ({ tenantId, envioId: criado!.id, volume })));
      await this.registrarSolicitacao(tx, tenantId, criado!.id, criado!.marca);
      await registrarAuditoriaLoja(tx, autor, tenantId, {
        acao: 'envio.solicitado',
        alvo: `pedido:${pedidoId}`,
        dados: {
          provedor: ativo.nome,
          documento_tipo: entrada.documento.tipo,
          status_anterior: atual ? 'falhou' : null,
          total: escolha.volumes.length,
        },
      });
    });
  }

  /**
   * Pede o cancelamento das etiquetas pagas (rota com `envios.gerir`). Envio `comprado`, `gerado`
   * ou `falhou` com etiqueta paga; senão 409 `nao_cancelavel` (ou `envio_em_andamento`).
   */
  async cancelar(pedidoId: string): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    await this.banco.transacao(async (tx) => {
      const [pedido] = await tx
        .select({ id: pedidos.id })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)));
      if (!pedido) throw new NotFoundException();
      const atual = await this.vigente(tx, tenantId, pedidoId, true);
      if (!atual) throw conflitoEnvio('nao_cancelavel');
      if (atual.estado === 'solicitado' || atual.estado === 'cancelamento_solicitado') {
        throw conflitoEnvio('envio_em_andamento');
      }
      const cancelavel =
        atual.estado === 'comprado' ||
        atual.estado === 'gerado' ||
        (atual.estado === 'falhou' && atual.comprometidas > 0);
      if (!cancelavel) throw conflitoEnvio('nao_cancelavel');
      const [gravado] = await tx
        .update(envios)
        .set({
          estado: 'cancelamento_solicitado',
          cancelamentoSolicitadoEm: sql`now()`,
          erroCodigo: null,
        })
        .where(and(eq(envios.tenantId, tenantId), eq(envios.id, atual.id)))
        .returning({ marca: sql<string>`${envios.cancelamentoSolicitadoEm}::text` });
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: EVENTO_ENVIO_CANCELAMENTO,
        agregadoId: atual.id,
        dados: { envioId: atual.id, marca: gravado!.marca },
        chaveIdempotencia: `${EVENTO_ENVIO_CANCELAMENTO}:${atual.id}:${gravado!.marca}`,
      });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'envio.cancelamento_solicitado',
        alvo: `pedido:${pedidoId}`,
        dados: { provedor: atual.provedor, status_anterior: atual.estado },
      });
    });
  }

  /**
   * URL de impressão das etiquetas geradas e ainda não postadas do envio, pedida ao provedor na hora (não é
   * guardada). 409 `sem_envio` sem etiqueta pronta; `frete_indisponivel` se o provedor do envio não
   * é mais o ativo. Erro do provedor sobe como ErroProvedorFrete.
   */
  async urlImpressao(pedidoId: string): Promise<string> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const envio = await this.banco.transacao(async (tx) => {
      const [pedido] = await tx
        .select({ id: pedidos.id })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)));
      if (!pedido) throw new NotFoundException();
      const atual = await this.vigente(tx, tenantId, pedidoId);
      // Com um volume já postado, os outros ainda se imprimem (só as etiquetas `gerada`).
      if (!atual || !IMPRIMIVEIS.includes(atual.estado)) return null;
      const ids = await tx
        .select({ id: envioEtiquetas.idExterno })
        .from(envioEtiquetas)
        .where(
          and(
            eq(envioEtiquetas.tenantId, tenantId),
            eq(envioEtiquetas.envioId, atual.id),
            eq(envioEtiquetas.estado, 'gerada'),
          ),
        )
        .orderBy(asc(envioEtiquetas.volume));
      return { provedor: atual.provedor, ids: ids.flatMap((e) => (e.id ? [e.id] : [])) };
    });
    if (!envio || envio.ids.length === 0) throw conflitoEnvio('sem_envio');
    const ativo = await this.operacoes(tenantId, envio.provedor);
    if (!ativo?.etiquetas) throw conflitoEnvio('frete_indisponivel');
    return ativo.etiquetas.urlImpressao(envio.ids);
  }

  /**
   * Consumidor de `envio.solicitado` (worker). Só age com o envio `solicitado` e a mesma marca
   * (evento antigo não atende um pedido novo). Para cada etiqueta, em ordem: carrinho (o id é gravado
   * logo em seguida), consulta, compra só se não está paga, consulta, geração só se não está gerada,
   * consulta. Todas geradas (ou já postadas): `gerado` em diante. Recusa definitiva (saldo insuficiente, dados recusados):
   * `falhou` com o código, e as pagas continuam pagas. Erro repetível sobe e a fila repete.
   */
  async processar(envioId: string, marca?: string): Promise<DesfechoEnvio> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.comTrava(tenantId, envioId, (renovar) =>
      this.comprarTravado(tenantId, envioId, marca, renovar),
    );
  }

  /**
   * Consumidor de `envio.cancelamento_solicitado` (worker). Para cada etiqueta paga: consulta; já
   * cancelada, segue; postada, recusa; senão cancela e consulta. Todas canceladas: `cancelado`
   * (o pedido pode comprar de novo). Recusa: o envio volta ao estado das etiquetas com
   * `cancelamento_recusado`.
   */
  async processarCancelamento(envioId: string, marca?: string): Promise<DesfechoEnvio> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.comTrava(tenantId, envioId, () => this.cancelarTravado(tenantId, envioId, marca));
  }

  /**
   * Rede de segurança (worker): compra ou cancelamento sem conclusão há mais de 15 min. Só consulta
   * (nunca compra nem cancela): o que o provedor diz é gravado; sem conclusão, a compra vira `falhou`
   * e o cancelamento volta ao estado das etiquetas, ambos com `sem_confirmacao` (o lojista tenta de
   * novo, e a nova tentativa consulta antes). Erro do provedor sobe e a fila repete.
   */
  async reconsultar(envioId: string): Promise<DesfechoEnvio> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.comTrava(tenantId, envioId, () => this.reconsultarTravado(tenantId, envioId));
  }

  private async comprarTravado(
    tenantId: string,
    envioId: string,
    marca: string | undefined,
    renovar: Renovar,
  ): Promise<DesfechoEnvio> {
    const dados = await this.lerParaCompra(tenantId, envioId);
    if (!dados || dados.envio.estado !== 'solicitado') return 'ignorado';
    if (marca !== undefined && dados.envio.marca !== marca) return 'ignorado';
    const { envio } = dados;
    const ops = (await this.operacoes(tenantId, envio.provedor))?.etiquetas;
    if (!ops) return this.falhar(tenantId, envioId, envio.marca, 'provedor_indisponivel');
    if (!dados.remetente)
      return this.falhar(tenantId, envioId, envio.marca, 'remetente_incompleto');

    // Antes de cada passo que fala com o provedor: a trava ainda é deste processo e o envio ainda
    // está `solicitado` com a mesma marca (senão outro processo, a varredura ou o lojista mudou).
    const aindaNaVez = async () => {
      await renovar();
      if (!(await this.naVez(tenantId, envioId, envio.marca))) {
        throw new ErroProvedorFrete('envio_mudou', 'O envio mudou durante a compra.', true);
      }
    };
    // A etiqueta em curso: numa recusa definitiva, o estado real dela é consultado antes da falha.
    let emCurso: { etiquetaId: string; id: string; estado: EstadoEtiqueta } | null = null;
    try {
      for (const etiqueta of dados.etiquetas) {
        // Gerada ou já com a transportadora: nada a comprar.
        if (GERADAS.includes(etiqueta.estado)) continue;
        // A nova tentativa com volume cancelado é recusada na rota; aqui só por segurança.
        if (etiqueta.estado === 'cancelada') {
          return this.falhar(tenantId, envioId, envio.marca, 'etiqueta_cancelada');
        }
        let id = etiqueta.idExterno;
        if (!id) {
          const conteudo = this.dadosDaEtiqueta(tenantId, dados, etiqueta.volume);
          if (!conteudo) {
            return this.falhar(tenantId, envioId, envio.marca, 'volume_sem_produtos');
          }
          await aindaNaVez();
          id = await ops.colocarNoCarrinho(conteudo);
          // Logo em seguida, numa transação própria e só se ninguém gravou antes: a próxima
          // tentativa consulta este id. Outro id já gravado: para sem comprar.
          if (!(await this.gravarCarrinho(tenantId, etiqueta.id, id))) {
            throw new ErroProvedorFrete('envio_concorrente', 'Etiqueta já no carrinho.', true);
          }
        }
        emCurso = {
          etiquetaId: etiqueta.id,
          id,
          estado: etiqueta.idExterno ? etiqueta.estado : 'no_carrinho',
        };
        let situacao = await ops.consultar(id);
        if (estadoPelaSituacao(emCurso.estado, situacao) === 'cancelada') {
          await this.gravarEtiqueta(tenantId, etiqueta.id, { estado: 'cancelada' });
          return this.falhar(tenantId, envioId, envio.marca, 'etiqueta_cancelada');
        }
        if (!situacao.pago) {
          await aindaNaVez();
          await ops.comprar(id);
          situacao = await ops.consultar(id);
          if (!situacao.pago) throw this.naoConfirmado('compra_nao_confirmada');
        }
        if (etiqueta.estado !== 'comprada') {
          await this.gravarEtiqueta(tenantId, etiqueta.id, { estado: 'comprada' });
          emCurso.estado = 'comprada';
        }
        if (!situacao.gerado) {
          await aindaNaVez();
          await ops.gerar(id);
          situacao = await ops.consultar(id);
          if (!situacao.gerado) throw this.naoConfirmado('geracao_nao_confirmada');
        }
        const estado = estadoPelaSituacao('comprada', situacao);
        await this.gravarEtiqueta(tenantId, etiqueta.id, {
          estado,
          ...codigosDaSituacao(situacao),
        });
        if (estado === 'cancelada') {
          return this.falhar(tenantId, envioId, envio.marca, 'etiqueta_cancelada');
        }
        emCurso = null;
      }
    } catch (erro) {
      if (erro instanceof ErroProvedorFrete && !erro.repetivel) {
        // Uma recusa (ex.: "já paga") não diz o estado real: consulta e grava antes da falha, para a
        // nova tentativa não descartar uma etiqueta paga. Erro repetível na consulta sobe.
        if (emCurso) await this.gravarSituacao(tenantId, emCurso, ops);
        return this.falhar(tenantId, envioId, envio.marca, erro.codigo);
      }
      throw erro;
    }
    return this.concluirCompra(tenantId, envioId, envio.marca);
  }

  private async cancelarTravado(
    tenantId: string,
    envioId: string,
    marca: string | undefined,
  ): Promise<DesfechoEnvio> {
    const dados = await this.lerEnvio(tenantId, envioId);
    if (!dados || dados.envio.estado !== 'cancelamento_solicitado') return 'ignorado';
    if (marca !== undefined && dados.envio.marcaCancelamento !== marca) return 'ignorado';
    const marcaAtual = dados.envio.marcaCancelamento!;
    const ops = (await this.operacoes(tenantId, dados.envio.provedor))?.etiquetas;
    if (!ops) return this.voltar(tenantId, envioId, marcaAtual, 'provedor_indisponivel');
    try {
      for (const etiqueta of dados.etiquetas) {
        if (!COMPROMETIDAS.includes(etiqueta.estado) || !etiqueta.idExterno) continue;
        const id = etiqueta.idExterno;
        let situacao = await ops.consultar(id);
        // Já com a transportadora: não cancela (nem se o provedor disser as duas coisas). O aviso de
        // postagem que chegou durante o cancelamento foi ignorado, então grava aqui.
        if (situacao.postado || POSTADAS.includes(etiqueta.estado)) {
          await this.gravarEtiqueta(tenantId, etiqueta.id, {
            estado: estadoPelaSituacao(etiqueta.estado, situacao),
            ...codigosDaSituacao(situacao),
          });
          return this.voltar(tenantId, envioId, marcaAtual, 'cancelamento_recusado');
        }
        // No carrinho e não paga: nada a cancelar (o worker não compra etiqueta de envio cancelado).
        if (!situacao.cancelado && !situacao.pago) continue;
        if (!situacao.cancelado) {
          // Recusa do provedor chega como erro definitivo (422); sem confirmação, a fila repete.
          await ops.cancelar(id);
          situacao = await ops.consultar(id);
          if (!situacao.cancelado) throw this.naoConfirmado('cancelamento_nao_confirmado');
        }
        await this.gravarEtiqueta(tenantId, etiqueta.id, { estado: 'cancelada' });
      }
    } catch (erro) {
      if (erro instanceof ErroProvedorFrete && !erro.repetivel) {
        return this.voltar(tenantId, envioId, marcaAtual, erro.codigo);
      }
      throw erro;
    }
    return this.concluirCancelamento(tenantId, envioId, marcaAtual);
  }

  private async reconsultarTravado(tenantId: string, envioId: string): Promise<DesfechoEnvio> {
    const dados = await this.lerEnvio(tenantId, envioId);
    if (!dados) return 'ignorado';
    const { envio } = dados;
    const desde =
      envio.estado === 'solicitado'
        ? envio.solicitadoEm
        : envio.estado === 'cancelamento_solicitado'
          ? envio.cancelamentoSolicitadoEm
          : null;
    if (!desde || desde.getTime() + ESPERA_CONFIRMACAO_ENVIO_MS > Date.now()) return 'ignorado';
    const cancelando = envio.estado === 'cancelamento_solicitado';
    const marca = cancelando ? envio.marcaCancelamento! : envio.marca;
    const ops = (await this.operacoes(tenantId, envio.provedor))?.etiquetas;
    if (!ops) {
      return cancelando
        ? this.voltar(tenantId, envioId, marca, 'provedor_indisponivel')
        : this.falhar(tenantId, envioId, marca, 'provedor_indisponivel');
    }
    const estados: EstadoEtiqueta[] = [];
    for (const etiqueta of dados.etiquetas) {
      let estado = etiqueta.estado;
      const consultar = cancelando ? COMPROMETIDAS.includes(estado) : !GERADAS.includes(estado);
      if (etiqueta.idExterno && estado !== 'cancelada' && consultar) {
        const situacao = await ops.consultar(etiqueta.idExterno);
        const novo = estadoPelaSituacao(estado, situacao);
        if (novo !== estado) {
          estado = novo;
          await this.gravarEtiqueta(tenantId, etiqueta.id, {
            estado,
            ...codigosDaSituacao(situacao),
          });
        }
      }
      estados.push(estado);
    }
    if (cancelando) {
      return estados.some((e) => PAGAS.includes(e))
        ? this.voltar(tenantId, envioId, marca, 'sem_confirmacao')
        : this.concluirCancelamento(tenantId, envioId, marca);
    }
    return estados.every((e) => GERADAS.includes(e))
      ? this.concluirCompra(tenantId, envioId, marca)
      : this.falhar(tenantId, envioId, marca, 'sem_confirmacao');
  }

  /** Repetir a compra só depois de `falhou`; com etiqueta paga, documento e serviço ficam. */
  private conferirRepeticao(atual: EnvioVigente, entrada: CompraEnvioEntrada): void {
    if (atual.estado === 'solicitado' || atual.estado === 'cancelamento_solicitado') {
      throw conflitoEnvio('envio_em_andamento');
    }
    if (atual.estado !== 'falhou') throw conflitoEnvio('envio_existente');
    if (atual.canceladas > 0 && atual.comprometidas > 0) {
      throw conflitoEnvio(
        'envio_existente',
        'Um volume teve a etiqueta cancelada: cancele o envio e compre de novo.',
      );
    }
    if (
      atual.comprometidas > 0 &&
      (!mesmoDocumento(atual, entrada.documento) ||
        (entrada.servicoId !== undefined && entrada.servicoId !== atual.servicoId))
    ) {
      throw conflitoEnvio(
        'envio_existente',
        'Há etiquetas no provedor: o documento e o serviço não mudam. Tente de novo com os mesmos ou cancele.',
      );
    }
  }

  private async registrarSolicitacao(
    tx: Transacao,
    tenantId: string,
    envioId: string,
    marca: string,
  ): Promise<void> {
    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: EVENTO_ENVIO_SOLICITADO,
      agregadoId: envioId,
      // A marca (instante do pedido) faz um evento antigo não atender um pedido novo.
      dados: { envioId, marca },
      chaveIdempotencia: `${EVENTO_ENVIO_SOLICITADO}:${envioId}:${marca}`,
    });
  }

  /** Envio vigente (não cancelado) do pedido, com a contagem de etiquetas pagas. */
  private async vigente(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
    travar = false,
  ): Promise<EnvioVigente | null> {
    const consulta = tx
      .select({
        id: envios.id,
        estado: envios.estado,
        provedor: envios.provedor,
        servicoId: envios.servicoId,
        documentoTipo: envios.documentoTipo,
        nfeChave: envios.nfeChave,
      })
      .from(envios)
      .where(
        and(
          eq(envios.tenantId, tenantId),
          eq(envios.pedidoId, pedidoId),
          ne(envios.estado, 'cancelado'),
        ),
      );
    const [envio] = travar ? await consulta.for('update') : await consulta;
    if (!envio) return null;
    const [contagem] = await tx
      .select({
        total: sql<number>`count(*)::int`,
        comprometidas: sql<number>`(count(*) filter (where ${inArray(envioEtiquetas.estado, [...COMPROMETIDAS])}))::int`,
        postadas: sql<number>`(count(*) filter (where ${inArray(envioEtiquetas.estado, [...POSTADAS])}))::int`,
        canceladas: sql<number>`(count(*) filter (where ${eq(envioEtiquetas.estado, 'cancelada')}))::int`,
      })
      .from(envioEtiquetas)
      .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.envioId, envio.id)));
    return {
      ...envio,
      estado: estadoEnvioSchema.parse(envio.estado),
      etiquetas: contagem?.total ?? 0,
      comprometidas: contagem?.comprometidas ?? 0,
      postadas: contagem?.postadas ?? 0,
      canceladas: contagem?.canceladas ?? 0,
    };
  }

  private async lerEnvio(tenantId: string, envioId: string) {
    return this.banco.transacao((tx) => this.lerEnvioTx(tx, tenantId, envioId));
  }

  private async lerEnvioTx(tx: Transacao, tenantId: string, envioId: string) {
    const [envio] = await tx
      .select({
        id: envios.id,
        pedidoId: envios.pedidoId,
        provedor: envios.provedor,
        servicoId: envios.servicoId,
        volumes: envios.volumes,
        documentoTipo: envios.documentoTipo,
        nfeChave: envios.nfeChave,
        estado: envios.estado,
        solicitadoEm: envios.solicitadoEm,
        cancelamentoSolicitadoEm: envios.cancelamentoSolicitadoEm,
        marca: sql<string>`${envios.solicitadoEm}::text`,
        marcaCancelamento: sql<string | null>`${envios.cancelamentoSolicitadoEm}::text`,
      })
      .from(envios)
      .where(and(eq(envios.tenantId, tenantId), eq(envios.id, envioId)));
    if (!envio) return null;
    const etiquetas = await tx
      .select({
        id: envioEtiquetas.id,
        volume: envioEtiquetas.volume,
        idExterno: envioEtiquetas.idExterno,
        estado: envioEtiquetas.estado,
      })
      .from(envioEtiquetas)
      .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.envioId, envioId)))
      .orderBy(asc(envioEtiquetas.volume));
    return {
      envio: { ...envio, estado: estadoEnvioSchema.parse(envio.estado) },
      etiquetas: etiquetas.map((e) => ({ ...e, estado: estadoEtiquetaSchema.parse(e.estado) })),
    };
  }

  /** O envio com o que a etiqueta leva: comprador, remetente e itens do pedido. */
  private async lerParaCompra(tenantId: string, envioId: string) {
    return this.banco.transacao(async (tx) => {
      const lido = await this.lerEnvioTx(tx, tenantId, envioId);
      if (!lido) return null;
      const [pedido] = await tx
        .select({
          nome: pedidos.clienteNome,
          cpf: pedidos.clienteCpf,
          telefone: pedidos.clienteTelefone,
          email: pedidos.clienteEmail,
          endereco: pedidos.enderecoEntrega,
        })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, lido.envio.pedidoId)));
      const itens = await tx
        .select({
          variacaoId: pedidoItens.variacaoId,
          produtoNome: pedidoItens.produtoNome,
          variacaoDescricao: pedidoItens.variacaoDescricao,
          precoUnitarioCentavos: pedidoItens.precoUnitarioCentavos,
          quantidade: pedidoItens.quantidade,
        })
        .from(pedidoItens)
        .where(
          and(eq(pedidoItens.tenantId, tenantId), eq(pedidoItens.pedidoId, lido.envio.pedidoId)),
        )
        .orderBy(asc(pedidoItens.produtoNome), asc(pedidoItens.variacaoDescricao));
      const [loja] = await tx.select().from(freteLoja).where(eq(freteLoja.tenantId, tenantId));
      return {
        ...lido,
        destinatario: pedido
          ? {
              nome: pedido.nome,
              documento: pedido.cpf,
              telefone: pedido.telefone,
              email: pedido.email,
              endereco: enderecoEntregaSchema.parse(pedido.endereco),
            }
          : null,
        remetente: loja
          ? {
              nome: loja.remetenteNome,
              documento: loja.remetenteDocumento,
              telefone: loja.remetenteTelefone,
              email: loja.remetenteEmail,
              endereco: loja.endereco,
              inscricaoEstadual: loja.inscricaoEstadual,
            }
          : null,
        itens,
      };
    });
  }

  /**
   * O que vai ao carrinho para um volume. Produtos do volume pelos ids da cotação; volume único sem
   * a lista (foto antiga) leva todos os itens. null: o volume não tem conteúdo conhecido.
   */
  private dadosDaEtiqueta(
    tenantId: string,
    dados: NonNullable<Awaited<ReturnType<EnviosService['lerParaCompra']>>>,
    indice: number,
  ): DadosEtiqueta | null {
    const { envio, remetente, destinatario, itens } = dados;
    const volume = volumesSchema.safeParse(envio.volumes).data?.[indice];
    if (!volume || !remetente || !destinatario) return null;
    const porId = new Map(itens.map((i) => [i.variacaoId, i]));
    let produtos = volume.produtos.flatMap((p) => {
      const item = porId.get(p.id);
      return item ? [{ item, quantidade: p.quantidade }] : [];
    });
    if (produtos.length === 0 && envio.volumes.length === 1) {
      produtos = itens.map((item) => ({ item, quantidade: item.quantidade }));
    }
    if (produtos.length === 0) return null;
    return {
      servicoId: envio.servicoId,
      remetente,
      destinatario,
      volume,
      produtos: produtos.map(({ item, quantidade }) => ({
        nome: `${item.produtoNome} ${item.variacaoDescricao}`.trim(),
        quantidade,
        precoUnitarioCentavos: item.precoUnitarioCentavos,
      })),
      documento:
        envio.documentoTipo === 'nfe' && envio.nfeChave
          ? { tipo: 'nfe', chave: envio.nfeChave }
          : { tipo: 'declaracao' },
      marcador: `${tenantId}:${envio.id}:${indice}`,
    };
  }

  private async gravarEtiqueta(
    tenantId: string,
    etiquetaId: string,
    valores: Partial<{
      idExterno: string;
      estado: EstadoEtiqueta;
      rastreio: string | null;
      protocolo: string | null;
    }>,
  ): Promise<void> {
    await this.banco.transacao((tx) =>
      tx
        .update(envioEtiquetas)
        .set(valores)
        .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.id, etiquetaId))),
    );
  }

  /** Grava o id do carrinho só se a etiqueta ainda não tem um; false se outro processo gravou. */
  private async gravarCarrinho(
    tenantId: string,
    etiquetaId: string,
    idExterno: string,
  ): Promise<boolean> {
    const linhas = await this.banco.transacao((tx) =>
      tx
        .update(envioEtiquetas)
        .set({ idExterno, estado: 'no_carrinho' })
        .where(
          and(
            eq(envioEtiquetas.tenantId, tenantId),
            eq(envioEtiquetas.id, etiquetaId),
            isNull(envioEtiquetas.idExterno),
          ),
        )
        .returning({ id: envioEtiquetas.id }),
    );
    return linhas.length === 1;
  }

  /** O envio ainda está `solicitado` com a marca desta compra. */
  private async naVez(tenantId: string, envioId: string, marca: string): Promise<boolean> {
    const linhas = await this.banco.transacao((tx) =>
      tx
        .select({ id: envios.id })
        .from(envios)
        .where(this.naMarca(tenantId, envioId, 'solicitado', marca)),
    );
    return linhas.length === 1;
  }

  /** Consulta a etiqueta e grava o estado real, se mudou. */
  private async gravarSituacao(
    tenantId: string,
    etiqueta: { etiquetaId: string; id: string; estado: EstadoEtiqueta },
    ops: OperacoesEtiqueta,
  ): Promise<void> {
    const situacao = await ops.consultar(etiqueta.id);
    const novo = estadoPelaSituacao(etiqueta.estado, situacao);
    if (novo === etiqueta.estado) return;
    await this.gravarEtiqueta(tenantId, etiqueta.etiquetaId, {
      estado: novo,
      ...codigosDaSituacao(situacao),
    });
  }

  private naoConfirmado(codigo: string): ErroProvedorFrete {
    return new ErroProvedorFrete(codigo, 'O provedor ainda não confirmou a etiqueta.', true);
  }

  /**
   * Roda `fn` com a trava do envio (chave com a loja). Sem a trava, outro worker está no mesmo envio:
   * erro repetível, e a fila tenta de novo depois.
   */
  private async comTrava<T>(
    tenantId: string,
    envioId: string,
    fn: (renovar: Renovar) => Promise<T>,
  ): Promise<T> {
    const trava = chaveRedisDaLoja(tenantId, 'envio-trava', envioId);
    const dono = randomUUID();
    if ((await this.redis.set(trava, dono, 'PX', VALIDADE_TRAVA_ENVIO_MS, 'NX')) !== 'OK') {
      throw new ErroProvedorFrete(
        'envio_concorrente',
        'Outro processo está tratando as etiquetas deste envio.',
        true,
      );
    }
    const renovar: Renovar = async () => {
      const renovou = await this.redis.eval(
        SCRIPT_RENOVAR,
        1,
        trava,
        dono,
        String(VALIDADE_TRAVA_ENVIO_MS),
      );
      if (renovou !== 1) {
        throw new ErroProvedorFrete(
          'envio_concorrente',
          'A trava do envio venceu: outro processo pode estar nas etiquetas.',
          true,
        );
      }
    };
    try {
      return await fn(renovar);
    } finally {
      await this.redis
        .eval(SCRIPT_SOLTAR, 1, trava, dono)
        .catch((erro: unknown) =>
          this.logger.warn(
            { envioId, erro: erro instanceof Error ? erro.name : 'desconhecido' },
            'trava do envio não solta',
          ),
        );
    }
  }

  /** Todas as etiquetas geradas ou além: o envio fica no estado delas (`gerado`, em geral). */
  private async concluirCompra(
    tenantId: string,
    envioId: string,
    marca: string,
  ): Promise<DesfechoEnvio> {
    return this.banco.transacao(async (tx) => {
      const estado = await this.estadoGravado(tx, tenantId, envioId);
      const [gerado] = await tx
        .update(envios)
        .set({ estado, erroCodigo: null })
        .where(this.naMarca(tenantId, envioId, 'solicitado', marca))
        .returning({ pedidoId: envios.pedidoId, provedor: envios.provedor });
      if (!gerado) return 'ignorado';
      await registrarFatoEnvio(tx, { tenantId, envioId, pedidoId: gerado.pedidoId, estado });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'envio.gerado',
        alvo: `pedido:${gerado.pedidoId}`,
        dados: { provedor: gerado.provedor, status_novo: estado },
      });
      return 'gerado';
    });
  }

  private async concluirCancelamento(
    tenantId: string,
    envioId: string,
    marca: string,
  ): Promise<DesfechoEnvio> {
    return this.banco.transacao(async (tx) => {
      const [cancelado] = await tx
        .update(envios)
        .set({ estado: 'cancelado', erroCodigo: null })
        .where(this.naMarca(tenantId, envioId, 'cancelamento_solicitado', marca))
        .returning({ pedidoId: envios.pedidoId, provedor: envios.provedor });
      if (!cancelado) return 'ignorado';
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'envio.cancelado',
        alvo: `pedido:${cancelado.pedidoId}`,
        dados: { provedor: cancelado.provedor, status_novo: 'cancelado' },
      });
      return 'cancelado';
    });
  }

  /** A compra falhou: `falhou` com o código, só se ainda está `solicitado` com a mesma marca. */
  private async falhar(
    tenantId: string,
    envioId: string,
    marca: string,
    codigoRecebido: string,
  ): Promise<DesfechoEnvio> {
    const codigo = CODIGO.test(codigoRecebido) ? codigoRecebido : 'erro_desconhecido';
    this.logger.warn({ envioId, codigo }, 'compra da etiqueta falhou');
    return this.banco.transacao(async (tx) => {
      const [falhou] = await tx
        .update(envios)
        .set({ estado: 'falhou', erroCodigo: codigo })
        .where(this.naMarca(tenantId, envioId, 'solicitado', marca))
        .returning({ pedidoId: envios.pedidoId, provedor: envios.provedor });
      if (!falhou) return 'ignorado';
      await registrarFatoEnvio(tx, {
        tenantId,
        envioId,
        pedidoId: falhou.pedidoId,
        estado: 'falhou',
      });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'envio.falhou',
        alvo: `pedido:${falhou.pedidoId}`,
        dados: { provedor: falhou.provedor, motivo: codigo },
      });
      return 'falhou';
    });
  }

  /**
   * O cancelamento não se concluiu: o envio volta ao estado das etiquetas (ver estadoPelasEtiquetas),
   * com o código, só se ainda está `cancelamento_solicitado` com a mesma marca.
   */
  private async voltar(
    tenantId: string,
    envioId: string,
    marca: string,
    codigoRecebido: string,
  ): Promise<DesfechoEnvio> {
    const codigo = CODIGO.test(codigoRecebido) ? codigoRecebido : 'erro_desconhecido';
    this.logger.warn({ envioId, codigo }, 'cancelamento da etiqueta não concluído');
    return this.banco.transacao(async (tx) => {
      const estado = await this.estadoGravado(tx, tenantId, envioId);
      const [voltou] = await tx
        .update(envios)
        .set({
          estado,
          erroCodigo: estado === 'cancelado' ? null : codigo,
          cancelamentoSolicitadoEm: null,
        })
        .where(this.naMarca(tenantId, envioId, 'cancelamento_solicitado', marca))
        .returning({ pedidoId: envios.pedidoId, provedor: envios.provedor });
      if (!voltou) return 'ignorado';
      await registrarFatoEnvio(tx, { tenantId, envioId, pedidoId: voltou.pedidoId, estado });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: estado === 'cancelado' ? 'envio.cancelado' : 'envio.cancelamento_recusado',
        alvo: `pedido:${voltou.pedidoId}`,
        dados: { provedor: voltou.provedor, motivo: codigo, status_novo: estado },
      });
      return estado === 'cancelado' ? 'cancelado' : 'voltou';
    });
  }

  /** Estado do envio pelas etiquetas gravadas (ver estadoPelasEtiquetas). */
  private async estadoGravado(
    tx: Transacao,
    tenantId: string,
    envioId: string,
  ): Promise<EstadoEnvio> {
    const etiquetas = await tx
      .select({ estado: envioEtiquetas.estado })
      .from(envioEtiquetas)
      .where(and(eq(envioEtiquetas.tenantId, tenantId), eq(envioEtiquetas.envioId, envioId)));
    return estadoPelasEtiquetas(etiquetas.map((e) => estadoEtiquetaSchema.parse(e.estado)));
  }

  private naMarca(
    tenantId: string,
    envioId: string,
    estado: 'solicitado' | 'cancelamento_solicitado',
    marca: string,
  ) {
    const coluna = estado === 'solicitado' ? envios.solicitadoEm : envios.cancelamentoSolicitadoEm;
    return and(
      eq(envios.tenantId, tenantId),
      eq(envios.id, envioId),
      eq(envios.estado, estado),
      sql`${coluna}::text = ${marca}`,
    );
  }
}

export type ImpedimentoDoEnvio = 'etiqueta_ativa' | 'ja_enviado';

function impedimentoDoEnvio(
  envio: Pick<EnvioVigente, 'estado' | 'comprometidas' | 'postadas'> | null,
): ImpedimentoDoEnvio | null {
  if (!envio) return null;
  if (envio.postadas > 0 || ENVIADOS.includes(envio.estado)) return 'ja_enviado';
  return envio.estado === 'falhou' && envio.comprometidas === 0 ? null : 'etiqueta_ativa';
}

interface EnvioVigente {
  id: string;
  estado: EstadoEnvio;
  provedor: string;
  servicoId: string;
  documentoTipo: string;
  nfeChave: string | null;
  /**
   * Quantas etiquetas o envio tem, quantas estão no provedor (carrinho ou pagas), quantas a
   * transportadora já recebeu e quantas foram canceladas.
   */
  etiquetas: number;
  comprometidas: number;
  postadas: number;
  canceladas: number;
}
