import { describe, expect, it } from 'vitest';
import { resumoDoErro } from './filtro-excecoes.js';

describe('resumoDoErro', () => {
  it('não leva mensagem, parâmetros nem detail do banco', () => {
    const causa = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'usuarios_lojista_email_key',
      detail: 'Key (email)=(ana@aurora.exemplo) already exists.',
    });
    const erro = new Error('Failed query: insert ... params: 52998224725,ana@aurora.exemplo', {
      cause: causa,
    });
    erro.name = 'DrizzleQueryError';
    const resumo = resumoDoErro(erro);
    expect(resumo).toEqual({
      tipo: 'DrizzleQueryError',
      codigo: '23505',
      restricao: 'usuarios_lojista_email_key',
    });
    expect(JSON.stringify(resumo)).not.toMatch(/52998224725|ana@aurora/);
  });

  it('lida com valores que não são Error', () => {
    expect(resumoDoErro('texto')).toEqual({ tipo: 'string' });
  });
});
