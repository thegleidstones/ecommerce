import { ServiceUnavailableException } from '@nestjs/common';
import { saudeProntoRespostaSchema, saudeVivoRespostaSchema } from '@ecommerce/contratos';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EstadoProcesso } from '../estado-processo.service.js';
import { SaudeController } from '../saude.controller.js';
import {
  type ConsultaBanco,
  type PingRedis,
  SaudeService,
  TEMPO_LIMITE_VERIFICACAO_MS,
} from '../saude.service.js';

const bancoOk: ConsultaBanco = { query: () => Promise.resolve({ rows: [] }) };
const redisOk: PingRedis = { ping: () => Promise.resolve('PONG') };

function criar(banco = bancoOk, redis = redisOk, estado = new EstadoProcesso()) {
  return new SaudeService('api', { APP_VERSION: '1.2.3' }, banco, redis, estado);
}

describe('SaudeService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('vivo responde ok com serviço e versão, no formato do contrato', () => {
    const resposta = criar().vivo();
    expect(saudeVivoRespostaSchema.parse(resposta)).toEqual({
      status: 'ok',
      servico: 'api',
      versao: '1.2.3',
    });
  });

  it('pronto fica ok quando Postgres e Redis respondem', async () => {
    const resposta = await criar().pronto();
    expect(saudeProntoRespostaSchema.parse(resposta).status).toBe('ok');
    expect(resposta.dependencias.postgres.status).toBe('ok');
    expect(resposta.dependencias.redis.status).toBe('ok');
  });

  it('pronto falha quando o Redis está fora, sem expor a mensagem do erro', async () => {
    const redisFora: PingRedis = {
      ping: () => Promise.reject(new Error('redis://usuario:senha@host recusou')),
    };
    const resposta = await criar(bancoOk, redisFora).pronto();
    expect(resposta.status).toBe('falha');
    expect(resposta.dependencias.redis.status).toBe('falha');
    expect(JSON.stringify(resposta)).not.toContain('senha');
  });

  it('pronto falha quando o Postgres não responde dentro do tempo limite', async () => {
    vi.useFakeTimers();
    const bancoTravado: ConsultaBanco = { query: () => new Promise(() => undefined) };
    const promessa = criar(bancoTravado).pronto();
    await vi.advanceTimersByTimeAsync(TEMPO_LIMITE_VERIFICACAO_MS + 1);
    const resposta = await promessa;
    expect(resposta.status).toBe('falha');
    expect(resposta.dependencias.postgres.status).toBe('falha');
  });

  it('pronto falha durante o encerramento, mesmo com dependências no ar', async () => {
    const estado = new EstadoProcesso();
    estado.marcarEncerrando();
    const resposta = await criar(bancoOk, redisOk, estado).pronto();
    expect(resposta).toMatchObject({ status: 'falha', encerrando: true });
  });
});

describe('SaudeController', () => {
  it('responde 503 com o corpo do contrato quando não está pronto', async () => {
    const estado = new EstadoProcesso();
    estado.marcarEncerrando();
    const controller = new SaudeController(criar(bancoOk, redisOk, estado));
    const erro = await controller.pronto().catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ServiceUnavailableException);
    const corpo = (erro as ServiceUnavailableException).getResponse();
    expect(saudeProntoRespostaSchema.parse(corpo).status).toBe('falha');
  });
});
