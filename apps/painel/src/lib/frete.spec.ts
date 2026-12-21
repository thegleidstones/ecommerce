import type { FreteLojaResposta } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import {
  type EntradaDadosEnvio,
  formularioDadosEnvioSchema,
  lerDadosEnvio,
  lerRetornoAutorizacao,
  salvarDadosEnvio,
  valoresDoFormulario,
} from './frete';

const SALVOS: FreteLojaResposta = {
  remetente: {
    nome: 'Aurora Modas',
    documento: '11222333000181',
    telefone: '11987654321',
    email: 'envio@aurora.exemplo',
    endereco: {
      cep: '01310100',
      logradouro: 'Av. Paulista',
      numero: '1000',
      bairro: 'Bela Vista',
      cidade: 'São Paulo',
      uf: 'SP',
    },
  },
  contingencia: { valorCentavos: 2500, prazoDias: 10 },
  postagemDias: 2,
};

describe('dados de envio: chamadas', () => {
  it('lê com GET e grava com PUT em /painel/frete', async () => {
    const chamadas: { metodo: string | undefined; caminho: string; corpo: unknown }[] = [];
    const buscar = vi.fn<typeof fetch>((url, init) => {
      chamadas.push({
        metodo: init?.method,
        caminho: new URL(url instanceof Request ? url.url : url.toString()).pathname,
        corpo: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(new Response(JSON.stringify(SALVOS), { status: 200 }));
    });
    const api = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
    expect(await lerDadosEnvio(api)).toEqual(SALVOS);
    const corpo = { remetente: SALVOS.remetente!, contingencia: null, postagemDias: 0 };
    await salvarDadosEnvio(api, corpo);
    expect(chamadas).toEqual([
      { metodo: 'GET', caminho: '/painel/frete', corpo: undefined },
      { metodo: 'PUT', caminho: '/painel/frete', corpo },
    ]);
  });
});

describe('dados de envio: formulário', () => {
  it('vazio quando a loja ainda não preencheu, sem contingência', () => {
    const valores = valoresDoFormulario({ remetente: null, contingencia: null, postagemDias: 0 });
    expect(valores.remetente.nome).toBe('');
    expect(valores.remetente.endereco.uf).toBe('');
    expect(valores.usarContingencia).toBe(false);
    expect(valores.contingencia).toEqual({ valorCentavos: null, prazoDias: null });
    expect(valores.postagemDias).toBe(0);
  });

  it('dias para postar: de 0 a 30, inteiro', () => {
    const com = (postagemDias: number) =>
      formularioDadosEnvioSchema.safeParse({ ...valoresDoFormulario(SALVOS), postagemDias });
    expect(com(0).success).toBe(true);
    expect(com(30).data?.postagemDias).toBe(30);
    for (const ruim of [31, -1, 1.5, Number.NaN]) {
      expect(com(ruim).error?.issues.map((i) => i.path.join('.'))).toEqual(['postagemDias']);
    }
  });

  it('ida e volta: o que está salvo vira o mesmo corpo do PUT', () => {
    const valores = valoresDoFormulario(SALVOS);
    expect(valores.usarContingencia).toBe(true);
    expect(formularioDadosEnvioSchema.parse(valores)).toEqual(SALVOS);
  });

  it('complemento e inscrição estadual vazios não são enviados', () => {
    const valores = valoresDoFormulario(SALVOS);
    const corpo = formularioDadosEnvioSchema.parse(valores);
    expect(corpo.remetente).not.toHaveProperty('inscricaoEstadual');
    expect(corpo.remetente.endereco).not.toHaveProperty('complemento');
    const preenchido: EntradaDadosEnvio = {
      ...valores,
      remetente: {
        ...valores.remetente,
        inscricaoEstadual: 'ISENTO',
        endereco: { ...valores.remetente.endereco, complemento: 'Sala 2' },
      },
    };
    expect(formularioDadosEnvioSchema.parse(preenchido).remetente).toMatchObject({
      inscricaoEstadual: 'ISENTO',
      endereco: { complemento: 'Sala 2' },
    });
  });

  it('contingência desmarcada vai como null, sem validar os campos dela', () => {
    const valores: EntradaDadosEnvio = {
      ...valoresDoFormulario(SALVOS),
      usarContingencia: false,
      contingencia: { valorCentavos: null, prazoDias: Number.NaN },
    };
    expect(formularioDadosEnvioSchema.parse(valores).contingencia).toBeNull();
  });

  it('contingência marcada exige valor e prazo', () => {
    const valores: EntradaDadosEnvio = {
      ...valoresDoFormulario(SALVOS),
      contingencia: { valorCentavos: null, prazoDias: 5 },
    };
    const resultado = formularioDadosEnvioSchema.safeParse(valores);
    expect(resultado.success).toBe(false);
    expect(resultado.error?.issues.map((i) => i.path.join('.'))).toEqual([
      'contingencia.valorCentavos',
    ]);
  });

  it('os erros do remetente apontam o campo do formulário', () => {
    const valores = valoresDoFormulario({ remetente: null, contingencia: null, postagemDias: 0 });
    const caminhos = formularioDadosEnvioSchema
      .safeParse(valores)
      .error?.issues.map((i) => i.path.join('.'));
    expect(caminhos).toEqual(
      expect.arrayContaining(['remetente.nome', 'remetente.documento', 'remetente.endereco.uf']),
    );
  });
});

describe('retorno da autorização', () => {
  it('com code e state: autorização', () => {
    expect(lerRetornoAutorizacao('?code=abc&state=xyz')).toEqual({
      tipo: 'autorizacao',
      dados: { code: 'abc', state: 'xyz' },
    });
  });

  it('com error: recusada, mesmo que venha code', () => {
    expect(lerRetornoAutorizacao('?error=access_denied&code=abc&state=xyz')).toEqual({
      tipo: 'recusada',
    });
  });

  it.each(['', '?code=abc', '?state=xyz', '?code=&state=xyz', `?code=a&state=${'s'.repeat(129)}`])(
    'sem algum dos dois, ou fora do limite: incompleta (%s)',
    (busca) => {
      expect(lerRetornoAutorizacao(busca)).toEqual({ tipo: 'incompleta' });
    },
  );
});
