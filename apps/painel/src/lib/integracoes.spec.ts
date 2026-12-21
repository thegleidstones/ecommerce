import type { IntegracaoPagamentoResposta } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import {
  alterarMetodos,
  ativarIntegracao,
  conectarIntegracao,
  desativarIntegracao,
  integracoesDePagamento,
  listarIntegracoes,
  mensagemConflitoIntegracao,
  mensagemErroConexao,
  metodosMudaram,
  nomeProvedor,
  ordenarMetodos,
  situacaoIntegracao,
  testarIntegracao,
  testeConcluido,
} from './integracoes';

const INTEGRACAO: IntegracaoPagamentoResposta = {
  categoria: 'pagamento',
  provedor: 'falso',
  ambiente: 'sandbox',
  configurada: true,
  credencialDica: null,
  ativa: false,
  metodos: ['pix'],
  metodosSuportados: ['pix', 'cartao'],
  statusConexao: 'nao_testada',
  erroCodigo: null,
  testadaEm: null,
  atualizadaEm: '2026-12-17T12:00:00.000Z',
};

interface Chamada {
  metodo: string | undefined;
  caminho: string;
  corpo: unknown;
}

function clienteFalso(corpo: unknown) {
  const chamadas: Chamada[] = [];
  const buscar = vi.fn<typeof fetch>((url, init) => {
    chamadas.push({
      metodo: init?.method,
      caminho: new URL(url instanceof Request ? url.url : url.toString()).pathname,
      corpo: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return Promise.resolve(new Response(JSON.stringify(corpo), { status: 200 }));
  });
  return { api: criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar }), chamadas };
}

describe('chamadas', () => {
  it('lista as integrações e os provedores disponíveis', async () => {
    const lista = {
      integracoes: [INTEGRACAO],
      provedoresPagamento: ['falso'],
      provedoresFrete: [],
    };
    const { api, chamadas } = clienteFalso(lista);
    expect(await listarIntegracoes(api)).toEqual(lista);
    expect(chamadas).toEqual([{ metodo: 'GET', caminho: '/painel/integracoes', corpo: undefined }]);
  });

  it('conecta com PUT e o corpo informado', async () => {
    const { api, chamadas } = clienteFalso(INTEGRACAO);
    expect(await conectarIntegracao(api, 'falso', { ambiente: 'sandbox' })).toEqual(INTEGRACAO);
    expect(chamadas).toEqual([
      {
        metodo: 'PUT',
        caminho: '/painel/integracoes/pagamento/falso',
        corpo: { ambiente: 'sandbox' },
      },
    ]);
  });

  it.each([
    ['testar', testarIntegracao],
    ['ativar', ativarIntegracao],
    ['desativar', desativarIntegracao],
  ] as const)('%s usa POST no caminho do provedor, sem corpo', async (nome, chamar) => {
    const { api, chamadas } = clienteFalso(INTEGRACAO);
    expect(await chamar(api, 'falso')).toEqual(INTEGRACAO);
    expect(chamadas).toEqual([
      { metodo: 'POST', caminho: `/painel/integracoes/pagamento/falso/${nome}`, corpo: undefined },
    ]);
  });

  it('altera as formas de pagamento com PUT em /metodos', async () => {
    const { api, chamadas } = clienteFalso({ ...INTEGRACAO, metodos: ['pix', 'cartao'] });
    expect((await alterarMetodos(api, 'falso', ['pix', 'cartao'])).metodos).toEqual([
      'pix',
      'cartao',
    ]);
    expect(chamadas).toEqual([
      {
        metodo: 'PUT',
        caminho: '/painel/integracoes/pagamento/falso/metodos',
        corpo: { metodos: ['pix', 'cartao'] },
      },
    ]);
  });

  it('recusa resposta fora do contrato', async () => {
    const { api } = clienteFalso({ ativa: 'sim' });
    await expect(ativarIntegracao(api, 'falso')).rejects.toMatchObject({ tipo: 'contrato' });
  });
});

describe('integracoesDePagamento', () => {
  it('com o falso nas duas categorias, devolve só o de pagamento', () => {
    const frete = { ...INTEGRACAO, categoria: 'frete' as const, ativa: true };
    expect(
      integracoesDePagamento({
        integracoes: [frete, INTEGRACAO],
        provedoresPagamento: ['falso'],
        provedoresFrete: ['falso'],
      }),
    ).toEqual([INTEGRACAO]);
  });
});

describe('situacaoIntegracao', () => {
  const com = (parcial: Partial<IntegracaoPagamentoResposta>) => ({ ...INTEGRACAO, ...parcial });

  it.each([
    ['desconectada', undefined, false],
    ['nao_testada', com({}), false],
    ['testando', com({}), true],
    ['testando', com({ ativa: true, statusConexao: 'ok' }), true],
    ['falhou', com({ statusConexao: 'falhou', erroCodigo: 'erro_desconhecido' }), false],
    ['pronta', com({ statusConexao: 'ok' }), false],
    ['ativa', com({ ativa: true, statusConexao: 'ok' }), false],
    ['ativa_com_aviso', com({ ativa: true, statusConexao: 'falhou' }), false],
  ] as const)('%s', (esperada, integracao, testando) => {
    expect(situacaoIntegracao(integracao, testando)).toBe(esperada);
  });

  it('sem conexão não há teste em andamento', () => {
    expect(situacaoIntegracao(undefined, true)).toBe('desconectada');
  });
});

describe('testeConcluido', () => {
  const data = '2026-12-17T12:00:00.000Z';

  it('conclui quando o primeiro resultado chega', () => {
    expect(testeConcluido({ testadaEm: null }, { testadaEm: data })).toBe(true);
  });

  it('não conclui enquanto a data é a mesma', () => {
    expect(testeConcluido({ testadaEm: null }, { testadaEm: null })).toBe(false);
    expect(testeConcluido({ testadaEm: data }, { testadaEm: data })).toBe(false);
  });

  it('conclui quando a data muda', () => {
    expect(testeConcluido({ testadaEm: data }, { testadaEm: '2026-12-17T12:00:05.000Z' })).toBe(
      true,
    );
  });

  it('não conclui se a integração sumiu da lista', () => {
    expect(testeConcluido({ testadaEm: data }, undefined)).toBe(false);
  });
});

describe('mensagens', () => {
  it('traduz os códigos conhecidos de falha da conexão', () => {
    expect(mensagemErroConexao('credenciais_ilegiveis')).toMatch(/credenciais de novo/);
    expect(mensagemErroConexao('erro_desconhecido')).toMatch(/inesperado/);
    // Códigos do Asaas (fatia 3b).
    expect(mensagemErroConexao('credenciais_invalidas')).toMatch(/recusou a chave/);
    expect(mensagemErroConexao('limite_provedor')).toMatch(/esperar/);
    expect(mensagemErroConexao('provedor_indisponivel')).toMatch(/não respondeu/);
    expect(mensagemErroConexao('requisicao_recusada')).toMatch(/recusou o pedido/);
    // Fatia 3c: o teste de conexão cria o webhook na conta do Asaas (até 10 por conta).
    expect(mensagemErroConexao('webhooks_esgotados')).toMatch(/10 webhooks/);
  });

  it('mostra o código quando não o conhece', () => {
    expect(mensagemErroConexao('chave_invalida')).toBe(
      'Falha ao conectar (código chave_invalida).',
    );
  });

  it('explica os 409', () => {
    expect(mensagemConflitoIntegracao({ motivo: 'conexao_nao_testada', mensagem: 'x' })).toMatch(
      /Teste a conexão/,
    );
    expect(mensagemConflitoIntegracao({ motivo: 'em_andamento' })).toMatch(/terminou antes/);
    expect(mensagemConflitoIntegracao({ motivo: 'outro' })).toMatch(/mudaram/);
  });

  it('dá nome ao provedor conhecido e mostra o identificador dos outros', () => {
    expect(nomeProvedor('falso')).toBe('Pagamento de teste');
    expect(nomeProvedor('antigo')).toBe('antigo');
  });
});

describe('formas de pagamento', () => {
  it('ordena as marcadas na ordem do contrato', () => {
    expect(ordenarMetodos(['cartao', 'pix'])).toEqual(['pix', 'cartao']);
    expect(ordenarMetodos(new Set(['cartao'] as const))).toEqual(['cartao']);
  });

  it('só há mudança quando o conjunto muda, não a ordem', () => {
    expect(metodosMudaram(['pix'], ['pix'])).toBe(false);
    expect(metodosMudaram(['pix', 'cartao'], ['cartao', 'pix'])).toBe(false);
    expect(metodosMudaram(['pix'], ['pix', 'cartao'])).toBe(true);
    expect(metodosMudaram(['pix', 'cartao'], ['cartao'])).toBe(true);
  });
});
