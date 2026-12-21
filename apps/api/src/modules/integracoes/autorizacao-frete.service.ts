import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ambienteIntegracaoSchema,
  type AmbienteIntegracao,
  type AutorizacaoFreteResposta,
  type ConcluirAutorizacaoFrete,
  type IntegracaoResposta,
} from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import type { TokensMelhorEnvio } from '../frete/melhor-envio/cliente-melhor-envio.js';
import { FabricaFreteMelhorEnvio } from '../frete/melhor-envio/fabrica-frete-melhor-envio.js';
import { ErroProvedorFrete } from '../frete/provedor-frete.js';
import { IntegracoesService } from './integracoes.service.js';

/** Tempo para o lojista entrar no Melhor Envio e autorizar. */
export const VALIDADE_STATE_SEGUNDOS = 10 * 60;

const pendenteSchema = z.object({ usuarioId: z.uuid(), ambiente: ambienteIntegracaoSchema });

const autorizacaoInvalida = () =>
  new BadRequestException({
    mensagem: 'A autorização não vale mais. Conecte de novo.',
    motivo: 'autorizacao_invalida',
  });

/**
 * Autorização (OAuth) do Melhor Envio pelo dono da loja (etapa 5, fatia 8a; decisão 0009). O
 * `state` é aleatório, de uso único, vale 10 min e fica preso à loja (chave do Redis) e ao usuário;
 * o Redis guarda só o SHA-256 dele. A troca do código é síncrona, exceção registrada à regra da
 * fila: o código vence logo e o lojista espera na página.
 */
@Injectable()
export class AutorizacaoFreteService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly contexto: ContextoRequisicao,
    private readonly limites: LimitesService,
    private readonly melhorEnvio: FabricaFreteMelhorEnvio,
    private readonly integracoes: IntegracoesService,
  ) {}

  async autorizar(ambiente: AmbienteIntegracao): Promise<AutorizacaoFreteResposta> {
    this.exigirDisponivel();
    const { tenantId, usuarioId } = this.dono();
    await this.limites.autorizacaoDeIntegracao(tenantId, 'autorizar');
    const state = randomBytes(32).toString('base64url');
    const url = this.melhorEnvio.urlAutorizacao(ambiente, state);
    if (!url) {
      throw new BadRequestException({
        mensagem: 'Este ambiente do provedor não está disponível aqui.',
        motivo: 'ambiente_indisponivel',
      });
    }
    await this.redis.set(
      this.chave(tenantId, state),
      JSON.stringify({ usuarioId, ambiente }),
      'EX',
      VALIDADE_STATE_SEGUNDOS,
    );
    return { url };
  }

  async concluir({ code, state }: ConcluirAutorizacaoFrete): Promise<IntegracaoResposta> {
    this.exigirDisponivel();
    const { tenantId, usuarioId } = this.dono();
    await this.limites.autorizacaoDeIntegracao(tenantId, 'concluir');
    const guardado = await this.redis.getdel(this.chave(tenantId, state));
    if (!guardado) throw autorizacaoInvalida();
    const pendente = pendenteSchema.parse(JSON.parse(guardado));
    const acesso = this.melhorEnvio.acesso(pendente.ambiente);
    if (pendente.usuarioId !== usuarioId || !acesso) throw autorizacaoInvalida();

    let tokens: TokensMelhorEnvio;
    try {
      // Fora de transação: chamada a terceiro.
      tokens = await acesso.cliente.trocarCodigo(acesso.aplicativo, code);
    } catch (erro) {
      if (!(erro instanceof ErroProvedorFrete)) throw erro;
      if (erro.codigo === 'reautorizar') throw autorizacaoInvalida();
      throw new ServiceUnavailableException({
        mensagem: 'O Melhor Envio não respondeu agora. Conecte de novo em instantes.',
        motivo: 'provedor_indisponivel',
      });
    }
    return this.integracoes.gravarAutorizacao(
      'frete',
      this.melhorEnvio.nome,
      pendente.ambiente,
      { ...tokens.credenciais },
      tokens.expiraEm,
    );
  }

  private exigirDisponivel(): void {
    if (!this.melhorEnvio.disponivel) {
      throw new NotFoundException({ mensagem: 'Integração não encontrada.' });
    }
  }

  private dono(): { tenantId: string; usuarioId: string } {
    const usuarioId = this.contexto.atual()?.ator?.id;
    if (!usuarioId) throw new Error('Autorização sem usuário no contexto.');
    return { tenantId: this.contexto.tenantIdObrigatorio(), usuarioId };
  }

  private chave(tenantId: string, state: string): string {
    return chaveRedisDaLoja(
      tenantId,
      'frete-oauth',
      createHash('sha256').update(state).digest('hex'),
    );
  }
}
