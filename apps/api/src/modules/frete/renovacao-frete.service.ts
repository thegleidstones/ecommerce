import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AmbienteIntegracao } from '@ecommerce/contratos';
import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../infra/auth/cofre-segredos.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { integracoesLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import {
  cifrarCredenciais,
  CredenciaisIlegiveisError,
  decifrarCredenciais,
} from '../integracoes/credenciais.js';
import {
  credenciaisMelhorEnvioSchema,
  type TokensMelhorEnvio,
} from './melhor-envio/cliente-melhor-envio.js';
import { FabricaFreteMelhorEnvio } from './melhor-envio/fabrica-frete-melhor-envio.js';
import { ErroProvedorFrete } from './provedor-frete.js';

/** Evento do outbox da integração que o lojista precisa autorizar de novo (etapa 6, fatia 4b). */
export const EVENTO_INTEGRACAO_REAUTORIZAR = 'integracao.reautorizar';

/** Bem acima do tempo máximo de uma chamada: some sozinha se o processo cair. */
const TRAVA_MS = 60_000;
const SOLTAR_TRAVA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

/** O mesmo prazo da função integracoes_a_renovar (migração 0025). */
const RENOVAR_ANTES_MS = 10 * 24 * 60 * 60_000;

/** O refresh token vale 45 dias, 15 a mais que o de acesso: depois disso não adianta tentar. */
const REFRESH_VENCIDO_MS = 15 * 24 * 60 * 60_000;

/** Os tokens novos só existem em memória até gravar: insiste numa queda breve do banco. */
const TENTATIVAS_GRAVACAO = 3;
const ESPERA_GRAVACAO_MS = 1_000;

export type ResultadoRenovacao =
  | 'renovada'
  /** Outra réplica está renovando. */
  | 'em_andamento'
  /** Já renovada, autorizada de novo ou à espera do lojista. */
  | 'dispensada'
  /** O ambiente da integração não está configurado aqui. */
  | 'sem_provedor'
  | 'credenciais_ilegiveis'
  /** O provedor recusou o refresh token: o lojista precisa autorizar de novo. */
  | 'reautorizar'
  /** O lojista autorizou de novo durante a chamada: o resultado dela foi descartado. */
  | 'substituida';

/**
 * Renovação dos tokens do Melhor Envio (etapa 5, fatia 8a; decisão 0009), no job
 * `renovar-integracao`, na loja do contexto. A trava no Redis e a releitura do vencimento dentro
 * dela fazem duas réplicas chamarem o provedor uma vez só. A chamada roda fora de transação e a
 * gravação só acontece se as credenciais cifradas ainda são as lidas: um teste de conexão no meio
 * não perde o token novo, e uma autorização nova não é sobrescrita. Não desativa a integração.
 * Erro do provedor ou da plataforma sobe, e a fila repete.
 */
@Injectable()
export class RenovacaoFreteService {
  private readonly logger = new Logger(RenovacaoFreteService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(COFRE_SEGREDOS) private readonly cofre: CofreSegredos,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly melhorEnvio: FabricaFreteMelhorEnvio,
  ) {}

  async renovar(integracaoId: string): Promise<ResultadoRenovacao> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const trava = chaveRedisDaLoja(tenantId, 'frete-renovacao-trava');
    const token = randomUUID();
    if ((await this.redis.set(trava, token, 'PX', TRAVA_MS, 'NX')) !== 'OK') return 'em_andamento';
    try {
      return await this.renovarTravada(tenantId, integracaoId);
    } finally {
      await this.redis.eval(SOLTAR_TRAVA, 1, trava, token).catch(() => undefined);
    }
  }

  private async renovarTravada(
    tenantId: string,
    integracaoId: string,
  ): Promise<ResultadoRenovacao> {
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(integracoesLoja)
        .where(
          and(
            eq(integracoesLoja.tenantId, tenantId),
            eq(integracoesLoja.id, integracaoId),
            eq(integracoesLoja.categoria, 'frete'),
            eq(integracoesLoja.provedor, this.melhorEnvio.nome),
          ),
        ),
    );
    if (
      !linha?.credenciaisCifradas ||
      !linha.credencialExpiraEm ||
      linha.credencialExpiraEm.getTime() >= Date.now() + RENOVAR_ANTES_MS ||
      linha.erroCodigo === 'reautorizar'
    ) {
      return 'dispensada';
    }
    const lidas = linha.credenciaisCifradas;
    // Antes de tudo que depende da plataforma: sem isso, ela ficaria para sempre na varredura.
    if (linha.credencialExpiraEm.getTime() < Date.now() - REFRESH_VENCIDO_MS) {
      return this.gravar(tenantId, integracaoId, lidas, null);
    }
    const acesso = this.melhorEnvio.acesso(linha.ambiente as AmbienteIntegracao);
    if (!acesso) return 'sem_provedor';

    const dono = { tenantId, categoria: 'frete', provedor: linha.provedor } as const;
    let refreshToken: string;
    try {
      const credenciais = credenciaisMelhorEnvioSchema.safeParse(
        decifrarCredenciais(this.cofre, dono, lidas),
      );
      if (!credenciais.success) throw new CredenciaisIlegiveisError();
      refreshToken = credenciais.data.refreshToken;
    } catch (erro) {
      if (!(erro instanceof CredenciaisIlegiveisError)) throw erro;
      this.logger.warn('credencial da integração de frete ilegível na renovação');
      return 'credenciais_ilegiveis';
    }

    let tokens: TokensMelhorEnvio | null;
    try {
      tokens = await acesso.cliente.renovarTokens(acesso.aplicativo, refreshToken);
    } catch (erro) {
      if (!(erro instanceof ErroProvedorFrete) || erro.codigo !== 'reautorizar') throw erro;
      tokens = null;
    }
    const novas = tokens && {
      credenciaisCifradas: cifrarCredenciais(this.cofre, dono, { ...tokens.credenciais }),
      credencialExpiraEm: tokens.expiraEm,
    };
    for (let tentativa = 1; ; tentativa += 1) {
      try {
        return await this.gravar(tenantId, integracaoId, lidas, novas);
      } catch (erro) {
        if (tentativa >= TENTATIVAS_GRAVACAO) throw erro;
        this.logger.warn({ tentativa }, 'gravação dos tokens renovados falhou: tentando de novo');
        await esperar(ESPERA_GRAVACAO_MS);
      }
    }
  }

  /** Grava os tokens novos, ou `reautorizar` sem eles, só se a credencial ainda é a lida. */
  private gravar(
    tenantId: string,
    integracaoId: string,
    lidas: string,
    novas: { credenciaisCifradas: string; credencialExpiraEm: Date } | null,
  ): Promise<ResultadoRenovacao> {
    const valores = novas ?? {
      statusConexao: 'falhou',
      erroCodigo: 'reautorizar',
      testadaEm: sql`now()`,
    };
    return this.banco.transacao(async (tx): Promise<ResultadoRenovacao> => {
      const [gravada] = await tx
        .update(integracoesLoja)
        .set(valores)
        .where(
          and(
            eq(integracoesLoja.tenantId, tenantId),
            eq(integracoesLoja.id, integracaoId),
            eq(integracoesLoja.credenciaisCifradas, lidas),
          ),
        )
        .returning({ marca: sql<string>`${integracoesLoja.testadaEm}::text` });
      if (!gravada) return 'substituida';
      if (!novas) {
        await gravarEventoOutbox(tx, {
          tenantId,
          tipo: EVENTO_INTEGRACAO_REAUTORIZAR,
          agregadoId: integracaoId,
          dados: { integracaoId },
          chaveIdempotencia: `${EVENTO_INTEGRACAO_REAUTORIZAR}:${integracaoId}:${gravada.marca}`,
        });
      }
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: novas ? 'integracao.renovada' : 'integracao.renovacao_recusada',
        alvo: `integracao:${integracaoId}`,
        dados: { categoria: 'frete', provedor: this.melhorEnvio.nome },
      });
      return novas ? 'renovada' : 'reautorizar';
    });
  }
}
