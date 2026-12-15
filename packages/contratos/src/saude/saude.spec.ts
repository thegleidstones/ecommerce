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
