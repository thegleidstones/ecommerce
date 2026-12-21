import { describe, expect, it } from 'vitest';
import { checkoutConflitoSchema } from '../pedidos/checkout.js';
import {
  alterarMetodosIntegracaoSchema,
  conectarIntegracaoCorpoSchema,
  conectarIntegracaoSchema,
  erroCodigoIntegracaoSchema,
  autorizarFreteSchema,
  concluirAutorizacaoFreteSchema,
  conectarFreteSchema,
  integracaoFreteRespostaSchema,
  integracaoPagamentoRespostaSchema,
  integracaoRespostaSchema,
} from './integracoes.js';

describe('conectar integração', () => {
  it('o falso não tem credencial e só existe em sandbox', () => {
    expect(conectarIntegracaoSchema.parse({ provedor: 'falso' })).toEqual({
      provedor: 'falso',
      ambiente: 'sandbox',
      credenciais: {},
    });
    expect(
      conectarIntegracaoSchema.safeParse({ provedor: 'falso', ambiente: 'producao' }).success,
    ).toBe(false);
    expect(
      conectarIntegracaoSchema.safeParse({ provedor: 'falso', credenciais: { chave: 'x' } })
        .success,
    ).toBe(false);
  });

  it('provedor desconhecido é recusado', () => {
    expect(conectarIntegracaoSchema.safeParse({ provedor: 'mercadopago' }).success).toBe(false);
  });

  it('o Asaas exige ambiente e chave de API, sem espaço e sem campo a mais', () => {
    const chaveApi = `$aact_${'a'.repeat(40)}`;
    expect(
      conectarIntegracaoSchema.parse({
        provedor: 'asaas',
        ambiente: 'sandbox',
        credenciais: { chaveApi: `  ${chaveApi} ` },
      }),
    ).toEqual({ provedor: 'asaas', ambiente: 'sandbox', credenciais: { chaveApi } });
    const vale = (dados: Record<string, unknown>) =>
      conectarIntegracaoSchema.safeParse({ provedor: 'asaas', ...dados }).success;
    expect(vale({ ambiente: 'producao', credenciais: { chaveApi } })).toBe(true);
    expect(vale({ credenciais: { chaveApi } })).toBe(false);
    expect(vale({ ambiente: 'sandbox' })).toBe(false);
    expect(vale({ ambiente: 'sandbox', credenciais: { chaveApi: 'curta' } })).toBe(false);
    expect(vale({ ambiente: 'sandbox', credenciais: { chaveApi: 'a'.repeat(301) } })).toBe(false);
    expect(
      vale({ ambiente: 'sandbox', credenciais: { chaveApi: `${chaveApi} ${chaveApi}` } }),
    ).toBe(false);
    // O token do webhook é gerado pela API: o cliente nunca o manda.
    expect(
      vale({ ambiente: 'sandbox', credenciais: { chaveApi, tokenWebhook: 'x'.repeat(40) } }),
    ).toBe(false);
  });

  it('corpo vazio vale; campo a mais não', () => {
    expect(conectarIntegracaoCorpoSchema.parse(undefined)).toEqual({});
    expect(conectarIntegracaoCorpoSchema.safeParse({ provedor: 'falso' }).success).toBe(false);
  });
});

describe('resposta da integração', () => {
  it('não tem campo de credencial', () => {
    for (const ramo of integracaoRespostaSchema.options) {
      expect(Object.keys(ramo.shape)).not.toContain('credenciais');
    }
  });

  it('erroCodigo é um código normalizado, nunca texto livre', () => {
    const valido = (codigo: string) => erroCodigoIntegracaoSchema.safeParse(codigo).success;
    expect(valido('credenciais_ilegiveis')).toBe(true);
    expect(valido('erro_desconhecido')).toBe(true);
    expect(valido('a'.repeat(64))).toBe(true);
    expect(valido('a'.repeat(66))).toBe(false);
    expect(valido('')).toBe(false);
    expect(valido('chave invalida')).toBe(false);
    expect(valido('Chave_Invalida')).toBe(false);
    expect(valido('<script>')).toBe(false);
    expect(integracaoPagamentoRespostaSchema.shape.erroCodigo.safeParse(null).success).toBe(true);
  });
});

describe('formas de pagamento da integração', () => {
  it('PUT dos métodos: só a lista, com ao menos um', () => {
    expect(alterarMetodosIntegracaoSchema.safeParse({ metodos: ['pix', 'cartao'] }).success).toBe(
      true,
    );
    expect(alterarMetodosIntegracaoSchema.safeParse({ metodos: [] }).success).toBe(false);
    expect(alterarMetodosIntegracaoSchema.safeParse({}).success).toBe(false);
    expect(
      alterarMetodosIntegracaoSchema.safeParse({ metodos: ['pix'], provedor: 'asaas' }).success,
    ).toBe(false);
  });

  it('só a resposta de pagamento traz os métodos aceitos e os suportados', () => {
    expect(Object.keys(integracaoPagamentoRespostaSchema.shape)).toEqual(
      expect.arrayContaining(['metodos', 'metodosSuportados']),
    );
    expect(Object.keys(integracaoFreteRespostaSchema.shape)).not.toContain('metodos');
  });
});

describe('checkout sem integração', () => {
  it('409 pagamento_indisponivel', () => {
    expect(checkoutConflitoSchema.safeParse({ motivo: 'pagamento_indisponivel' }).success).toBe(
      true,
    );
  });
});

describe('integração de frete', () => {
  it('PUT só conecta o falso; o Melhor Envio não aceita credencial digitada', () => {
    expect(conectarFreteSchema.parse({ provedor: 'falso' }).ambiente).toBe('sandbox');
    expect(conectarFreteSchema.safeParse({ provedor: 'melhor_envio' }).success).toBe(false);
    expect(conectarFreteSchema.safeParse({ provedor: 'falso', ambiente: 'producao' }).success).toBe(
      false,
    );
  });

  it('autorizar exige o ambiente; concluir limita o tamanho de code e state', () => {
    expect(autorizarFreteSchema.safeParse({}).success).toBe(false);
    const vale = (code: string, state: string) =>
      concluirAutorizacaoFreteSchema.safeParse({ code, state }).success;
    expect(vale('c', 's')).toBe(true);
    expect(vale('', 's')).toBe(false);
    expect(vale('c'.repeat(4097), 's')).toBe(false);
    expect(vale('c', 's'.repeat(129))).toBe(false);
  });

  it('409 frete_indisponivel no checkout', () => {
    expect(checkoutConflitoSchema.safeParse({ motivo: 'frete_indisponivel' }).success).toBe(true);
  });
});
