import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ID_FRETE_CONTINGENCIA, opcaoFreteSchema } from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { LimitesService, MuitasTentativasException } from '../../infra/auth/limites.service.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { dadosEnvioParaCotacao } from './dados-envio.service.js';
import { volumeFreteSchema } from './frete-do-pedido.js';
import {
  ErroProvedorFrete,
  type ItemCotacao,
  type OpcaoCotada,
  type ProvedorFrete,
} from './provedor-frete.js';
import { ResolvedorProvedorFrete } from './resolvedor-provedor-frete.js';

/** Cotação igual (mesmos itens, origem, destino e prazo de postagem) vale 10 min. */
const VALIDADE_CACHE_S = 10 * 60;
/** Depois de uma falha que pode passar, o provedor descansa 30 s: a contingência responde. */
const DISJUNTOR_MS = 30_000;
/**
 * Chamadas que de fato chegam ao provedor, por loja, na janela dos limites (15 min). Acima disso,
 * contingência sem abrir o disjuntor: quem varia CEP e carrinho para furar o cache não gasta a cota
 * da loja no provedor.
 */
const MAX_CHAMADAS_PROVEDOR_POR_LOJA = 600;
/** Um aviso de variação sem medida por loja nesta janela (o problema se repete a cada cotação). */
const AVISO_MEDIDAS_S = 15 * 60;

/**
 * Resultado de uma ida ao provedor: opções (cacheáveis), recusa definitiva do pedido (4xx: CEP ou
 * pacote que ele não aceita; vira "não entregamos", sem cache e sem contingência) ou falha (a
 * contingência decide).
 */
type ResultadoProvedor =
  { tipo: 'opcoes'; opcoes: OpcaoCotada[] } | { tipo: 'recusada' } | { tipo: 'falha' };

const opcaoCotadaSchema = opcaoFreteSchema.extend({ volumes: z.array(volumeFreteSchema) });
const cacheSchema = z.array(opcaoCotadaSchema);

/** Uma opção pronta para mostrar e gravar: o prazo já soma os dias para postar. */
export type OpcaoDaCotacao = OpcaoCotada & { contingencia: boolean };

export interface CotacaoFrete {
  /** Provedor da integração ativa (vai para a foto do pedido). */
  provedor: string;
  /** Ordenadas por valor e prazo. Vazia: nenhuma transportadora atende o CEP. */
  opcoes: OpcaoDaCotacao[];
}

/** Provedor fora do ar (ou disjuntor aberto) e a loja sem frete de contingência: 503. */
export class FreteIndisponivelError extends Error {
  constructor() {
    super('Frete indisponível no momento.');
    this.name = 'FreteIndisponivelError';
  }
}

/**
 * Cotação do frete da loja (etapa 5, fatia 8c; decisão 0009), usada pela rota de cotação e pelo
 * checkout. Lê itens e dados de envio numa transação curta, chama o provedor FORA dela, guarda o
 * sucesso no Redis por 10 min (por loja) e, se o provedor falha, cai no frete de contingência da
 * loja. Um disjuntor por loja evita martelar um provedor fora do ar.
 */
@Injectable()
export class CotacaoFreteService {
  private readonly logger = new Logger(CotacaoFreteService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly resolvedor: ResolvedorProvedorFrete,
    private readonly limites: LimitesService,
  ) {}

  /** A loja tem um frete ativo que cota (sem chamar o provedor). */
  async temFreteAtivo(): Promise<boolean> {
    return (await this.resolvedor.daLoja(this.contexto.tenantIdObrigatorio())) !== null;
  }

  /**
   * null: a loja não tem frete ativo (409). `lerItens` roda na transação da loja e devolve os itens
   * vendáveis do carrinho com medidas e preço. FreteIndisponivelError: provedor fora e sem
   * contingência.
   */
  async cotar(
    destinoCep: string,
    lerItens: (tx: Transacao) => Promise<ItemCotacao[]>,
  ): Promise<CotacaoFrete | null> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const ativo = await this.resolvedor.daLoja(tenantId);
    if (!ativo) return null;
    const { adaptador, integracaoId } = ativo;
    const { itens, envio } = await this.banco.transacao(async (tx) => ({
      itens: await lerItens(tx),
      envio: await dadosEnvioParaCotacao(tx, tenantId),
    }));
    // Nada vendável (o checkout responde sem_saldo): sem chamar o provedor.
    if (itens.length === 0) return { provedor: adaptador.nome, opcoes: [] };

    const ordenados = [...itens].sort((a, b) => a.variacaoId.localeCompare(b.variacaoId));
    const resumo = createHash('sha256')
      .update(
        JSON.stringify([
          integracaoId,
          adaptador.nome,
          envio.origemCep,
          destinoCep,
          envio.postagemDias,
          ordenados.map((i) => [
            i.variacaoId,
            i.quantidade,
            i.precoUnitarioCentavos,
            i.pesoG,
            i.alturaMm,
            i.larguraMm,
            i.comprimentoMm,
          ]),
        ]),
      )
      .digest('hex');
    const chaveCache = chaveRedisDaLoja(tenantId, 'frete-cotacao', resumo);

    let cotadas = await this.doCache(chaveCache);
    if (!cotadas) {
      const resultado = await this.doProvedor(tenantId, adaptador, {
        origemCep: envio.origemCep,
        destinoCep,
        itens: ordenados,
      });
      if (resultado.tipo === 'recusada') return { provedor: adaptador.nome, opcoes: [] };
      if (resultado.tipo === 'opcoes') {
        cotadas = resultado.opcoes;
        await this.redis.set(chaveCache, JSON.stringify(cotadas), 'EX', VALIDADE_CACHE_S);
      }
    }

    let opcoes: OpcaoDaCotacao[];
    if (cotadas) {
      opcoes = cotadas.map((o) => ({ ...o, contingencia: false }));
    } else {
      // Nunca vai para o cache: na próxima, o provedor pode ter voltado.
      if (!envio.contingencia) throw new FreteIndisponivelError();
      opcoes = [
        {
          id: ID_FRETE_CONTINGENCIA,
          nome: 'Entrega padrão',
          transportadora: null,
          prazoDias: envio.contingencia.prazoDias,
          valorCentavos: envio.contingencia.valorCentavos,
          volumes: [],
          contingencia: true,
        },
      ];
    }
    return {
      provedor: adaptador.nome,
      opcoes: opcoes
        .map((o) => ({ ...o, prazoDias: o.prazoDias + envio.postagemDias }))
        .sort(
          (a, b) =>
            a.valorCentavos - b.valorCentavos ||
            a.prazoDias - b.prazoDias ||
            a.id.localeCompare(b.id),
        ),
    };
  }

  /** Cotação guardada, validada de novo (o Redis não é fonte de verdade). */
  private async doCache(chave: string): Promise<OpcaoCotada[] | null> {
    const guardado = await this.redis.get(chave);
    if (!guardado) return null;
    try {
      const lido = cacheSchema.safeParse(JSON.parse(guardado));
      return lido.success ? lido.data : null;
    } catch {
      return null;
    }
  }

  /**
   * Uma ida ao provedor, com o disjuntor e o teto da loja. Só falha transitória, credencial recusada
   * e problema de cadastro da loja (sem medida, sem remetente) caem na contingência.
   */
  private async doProvedor(
    tenantId: string,
    adaptador: ProvedorFrete,
    pedido: Parameters<ProvedorFrete['cotar']>[0],
  ): Promise<ResultadoProvedor> {
    const disjuntor = chaveRedisDaLoja(tenantId, 'frete-disjuntor');
    if ((await this.redis.exists(disjuntor)) === 1) return { tipo: 'falha' };
    const incompletas = pedido.itens
      .filter((i) => [i.pesoG, i.alturaMm, i.larguraMm, i.comprimentoMm].includes(null))
      .map((i) => i.variacaoId);
    if (incompletas.length > 0) {
      const primeiro = await this.redis.set(
        chaveRedisDaLoja(tenantId, 'frete-aviso-medidas'),
        '1',
        'EX',
        AVISO_MEDIDAS_S,
        'NX',
      );
      // Só os ids, uma vez por janela: é problema do cadastro da loja (a loja vai no log pelo
      // contexto).
      if (primeiro === 'OK') {
        this.logger.warn({ variacaoIds: incompletas }, 'variação sem peso ou medida na cotação');
      }
    }
    try {
      await this.limites
        .daLoja(tenantId)
        .porValor('frete-provedor', adaptador.nome, MAX_CHAMADAS_PROVEDOR_POR_LOJA);
    } catch (erro) {
      if (!(erro instanceof MuitasTentativasException)) throw erro;
      // Teto nosso: contingência, sem abrir o disjuntor (o provedor está bem).
      return { tipo: 'falha' };
    }
    try {
      return { tipo: 'opcoes', opcoes: await adaptador.cotar(pedido) };
    } catch (erro) {
      if (!(erro instanceof ErroProvedorFrete)) throw erro;
      if (erro.codigo !== 'medidas_incompletas') {
        this.logger.warn({ codigo: erro.codigo }, 'cotação de frete falhou');
      }
      // O provedor recusou este pedido (CEP ou pacote): não é queda, a contingência não vale.
      if (erro.codigo === 'requisicao_recusada') return { tipo: 'recusada' };
      if (erro.repetivel || erro.codigo === 'credenciais_invalidas') {
        await this.redis.set(disjuntor, '1', 'PX', DISJUNTOR_MS);
      }
      return { tipo: 'falha' };
    }
  }
}
