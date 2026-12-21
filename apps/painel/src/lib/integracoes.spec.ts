import type { IntegracaoFreteResposta, IntegracaoPagamentoResposta } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import {
  alterarMetodos,
  ativarIntegracao,
  autorizarFrete,
  concluirAutorizacaoFrete,
  conectarIntegracao,
  desativarIntegracao,
  desconectarFrete,
  descricaoProvedor,
  integracoesDaCategoria,
  integracoesDeFrete,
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

const FRETE: IntegracaoFreteResposta = {
  categoria: 'frete',
  provedor: 'melhor_envio',
  ambiente: 'sandbox',
  configurada: true,
  credencialDica: null,
  ativa: false,
  statusConexao: 'ok',
  erroCodigo: null,
  testadaEm: '2026-12-17T12:00:00.000Z',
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
    expect(await conectarIntegracao(api, 'pagamento', 'falso', { ambiente: 'sandbox' })).toEqual(
      INTEGRACAO,
    );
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
  ] as const)(
    '%s usa POST no caminho da categoria e do provedor, sem corpo',
    async (nome, chamar) => {
      const pagamento = clienteFalso(INTEGRACAO);
      expect(await chamar(pagamento.api, 'pagamento', 'falso')).toEqual(INTEGRACAO);
      const frete = clienteFalso({ ...FRETE, provedor: 'falso' });
      expect((await chamar(frete.api, 'frete', 'falso')).categoria).toBe('frete');
      expect([...pagamento.chamadas, ...frete.chamadas]).toEqual([
        {
          metodo: 'POST',
          caminho: `/painel/integracoes/pagamento/falso/${nome}`,
          corpo: undefined,
        },
        { metodo: 'POST', caminho: `/painel/integracoes/frete/falso/${nome}`, corpo: undefined },
      ]);
    },
  );

  it('a resposta precisa ser da categoria pedida', async () => {
    const { api } = clienteFalso(INTEGRACAO);
    await expect(ativarIntegracao(api, 'frete', 'falso')).rejects.toMatchObject({
      tipo: 'contrato',
    });
  });

  it('Melhor Envio: autorizar, concluir e desconectar', async () => {
    const autorizar = clienteFalso({ url: 'https://melhorenvio.exemplo/oauth/authorize?x=1' });
    expect((await autorizarFrete(autorizar.api, 'producao')).url).toContain('oauth');
    const concluir = clienteFalso(FRETE);
    await concluirAutorizacaoFrete(concluir.api, { code: 'c', state: 's' });
    const desconectar = clienteFalso({ ...FRETE, configurada: false });
    expect((await desconectarFrete(desconectar.api)).configurada).toBe(false);
    const base = '/painel/integracoes/frete/melhor_envio';
    expect([...autorizar.chamadas, ...concluir.chamadas, ...desconectar.chamadas]).toEqual([
      { metodo: 'POST', caminho: `${base}/autorizar`, corpo: { ambiente: 'producao' } },
      { metodo: 'POST', caminho: `${base}/concluir`, corpo: { code: 'c', state: 's' } },
      { metodo: 'POST', caminho: `${base}/desconectar`, corpo: undefined },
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
    await expect(ativarIntegracao(api, 'pagamento', 'falso')).rejects.toMatchObject({
      tipo: 'contrato',
    });
  });
});

describe('integrações por categoria', () => {
  const frete = { ...FRETE, provedor: 'falso', ativa: true };
  const lista = {
    integracoes: [frete, INTEGRACAO],
    provedoresPagamento: ['falso' as const],
    provedoresFrete: ['falso' as const],
  };

  it('com o falso nas duas categorias, cada uma devolve só o seu', () => {
    expect(integracoesDePagamento(lista)).toEqual([INTEGRACAO]);
    expect(integracoesDeFrete(lista)).toEqual([frete]);
    expect(integracoesDaCategoria(lista, 'pagamento')).toEqual([INTEGRACAO]);
    expect(integracoesDaCategoria(lista, 'frete')).toEqual([frete]);
  });

  it('descreve o falso de cada categoria com o próprio nome', () => {
    expect(nomeProvedor('pagamento', 'falso')).toBe('Pagamento de teste');
    expect(nomeProvedor('frete', 'falso')).toBe('Frete de teste');
    expect(nomeProvedor('frete', 'melhor_envio')).toBe('Melhor Envio');
    expect(descricaoProvedor('frete', 'melhor_envio')).toMatchObject({
      porAutorizacao: true,
      campos: [],
    });
    expect(descricaoProvedor('frete', 'asaas')).toBeNull();
    expect(descricaoProvedor('pagamento', 'toString')).toBeNull();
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

  it('desconectada (sem as credenciais que o provedor exige) conta como não conectada', () => {
    expect(situacaoIntegracao({ ...FRETE, configurada: false, statusConexao: 'nao_testada' })).toBe(
      'desconectada',
    );
    expect(situacaoIntegracao({ ...FRETE, configurada: false }, true)).toBe('desconectada');
  });

  it('autorização vencida pede para conectar de novo', () => {
    const vencida = { ...FRETE, statusConexao: 'falhou' as const, erroCodigo: 'reautorizar' };
    expect(situacaoIntegracao(vencida)).toBe('reautorizar');
    expect(situacaoIntegracao({ ...vencida, ativa: true })).toBe('ativa_com_aviso');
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

  it('no frete, fala de autorização, não de chave', () => {
    expect(mensagemErroConexao('credenciais_invalidas', 'frete')).toMatch(/Conecte de novo/);
    expect(mensagemErroConexao('credenciais_invalidas', 'frete')).not.toMatch(/chave/);
    expect(mensagemErroConexao('reautorizar', 'frete')).toMatch(/venceu ou foi cancelada/);
    expect(mensagemErroConexao('aplicativo_recusado', 'frete')).toMatch(/suporte/);
    // Os comuns valem também no frete.
    expect(mensagemErroConexao('limite_provedor', 'frete')).toMatch(/esperar/);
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
    expect(mensagemConflitoIntegracao({ motivo: 'remetente_incompleto' })).toMatch(
      /dados de envio/,
    );
    expect(mensagemConflitoIntegracao({ motivo: 'outro' })).toMatch(/mudaram/);
  });

  it('dá nome ao provedor conhecido e mostra o identificador dos outros', () => {
    expect(nomeProvedor('pagamento', 'falso')).toBe('Pagamento de teste');
    expect(nomeProvedor('pagamento', 'antigo')).toBe('antigo');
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
