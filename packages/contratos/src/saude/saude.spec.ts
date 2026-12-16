import { describe, expect, it } from 'vitest';
import { saudeProntoRespostaSchema, saudeVivoRespostaSchema } from './saude.js';

describe('contratos de saúde', () => {
  it('aceita uma resposta de prontidão válida', () => {
    const resposta = {
      status: 'ok',
      servico: 'api',
      versao: '1.0.0',
      encerrando: false,
      dependencias: {
        postgres: { status: 'ok', latenciaMs: 3 },
        redis: { status: 'ok', latenciaMs: 1 },
      },
    };
    expect(saudeProntoRespostaSchema.parse(resposta)).toEqual(resposta);
  });

  it('rejeita dependência ausente e serviço desconhecido', () => {
    expect(
      saudeProntoRespostaSchema.safeParse({
        status: 'ok',
        servico: 'loja',
        versao: '1',
        encerrando: false,
        dependencias: { postgres: { status: 'ok', latenciaMs: 1 } },
      }).success,
    ).toBe(false);
  });

  it('vivo só aceita status ok', () => {
    expect(
      saudeVivoRespostaSchema.safeParse({ status: 'falha', servico: 'api', versao: '1' }).success,
    ).toBe(false);
  });
});

describe('contratos de saúde da loja', () => {
  it('aceita Redis ok, com falha ou desligado, e nada além disso', async () => {
    const { saudeProntoLojaRespostaSchema } = await import('./saude.js');
    const base = { status: 'ok', servico: 'loja', versao: '1' } as const;
    for (const redis of [
      { status: 'ok', latenciaMs: 1 },
      { status: 'falha', latenciaMs: 500 },
      { status: 'desligado' },
    ]) {
      expect(
        saudeProntoLojaRespostaSchema.safeParse({ ...base, dependencias: { redis } }).success,
      ).toBe(true);
    }
    expect(
      saudeProntoLojaRespostaSchema.safeParse({
        ...base,
        servico: 'api',
        dependencias: { redis: { status: 'desligado' } },
      }).success,
    ).toBe(false);
  });
});
