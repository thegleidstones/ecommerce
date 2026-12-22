import { type EnvioPainel, estadoEnvioSchema, type EstadoEtiqueta } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import {
  acoesEnvio,
  cancelarEnvio,
  comprarEnvio,
  envioTerminou,
  imprimirEnvio,
  mensagemConflitoEnvio,
  mensagemErroDoEnvio,
  mensagemErroEnvio,
  motivoConflitoEnvio,
  opcoesEnvio,
  SELO_ENVIO,
  validarChaveNfe,
  volumesAPostar,
} from './envios';

const CHAVE_VALIDA = '35261212345678000199550010000001231000000124';

const ENVIO: EnvioPainel = {
  id: '00000000-0000-4000-8000-000000000001',
  estado: 'solicitado',
  servicoId: '1',
  nome: 'PAC',
  transportadora: 'Correios',
  documento: { tipo: 'declaracao', finalChave: null },
  erroCodigo: null,
  etiquetas: [
    { volume: 0, estado: 'pendente', rastreio: null, urlRastreio: null, protocolo: null },
  ],
  solicitadoEm: '2026-12-21T12:00:00.000Z',
};

const etiquetas = (...estados: EstadoEtiqueta[]): EnvioPainel['etiquetas'] =>
  estados.map((estado, volume) => ({
    volume,
    estado,
    rastreio: null,
    urlRastreio: null,
    protocolo: null,
  }));

function clienteGravando(status: number, resposta: unknown) {
  const chamadas: { metodo: string | undefined; caminho: string; corpo: unknown }[] = [];
  const buscar = vi.fn<typeof fetch>((url, init) => {
    chamadas.push({
      metodo: init?.method,
      caminho: new URL(url instanceof Request ? url.url : url.toString()).pathname,
      corpo: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    });
    return Promise.resolve(new Response(JSON.stringify(resposta), { status }));
  });
  return { api: criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar }), chamadas };
}

describe('chamadas', () => {
  it('comprarEnvio: POST com o corpo, id codificado, valida o envio', async () => {
    const { api, chamadas } = clienteGravando(202, ENVIO);
    const corpo = { documento: { tipo: 'declaracao' as const } };
    expect(await comprarEnvio(api, 'p/1', corpo)).toEqual(ENVIO);
    expect(chamadas).toEqual([{ metodo: 'POST', caminho: '/painel/pedidos/p%2F1/envio', corpo }]);
  });

  it('opcoesEnvio, imprimirEnvio e cancelarEnvio: POST sem corpo nas rotas certas', async () => {
    const opcoes = { opcoes: [] };
    const a = clienteGravando(200, opcoes);
    expect(await opcoesEnvio(a.api, 'p1')).toEqual(opcoes);
    const b = clienteGravando(200, { url: 'https://melhorenvio.test/imprimir/1' });
    expect(await imprimirEnvio(b.api, 'p1')).toEqual({
      url: 'https://melhorenvio.test/imprimir/1',
    });
    const c = clienteGravando(202, { ...ENVIO, estado: 'cancelamento_solicitado' });
    expect((await cancelarEnvio(c.api, 'p1')).estado).toBe('cancelamento_solicitado');
    expect([...a.chamadas, ...b.chamadas, ...c.chamadas]).toEqual([
      { metodo: 'POST', caminho: '/painel/pedidos/p1/envio/opcoes', corpo: undefined },
      { metodo: 'POST', caminho: '/painel/pedidos/p1/envio/impressao', corpo: undefined },
      { metodo: 'POST', caminho: '/painel/pedidos/p1/envio/cancelar', corpo: undefined },
    ]);
  });

  it('resposta fora do contrato falha', async () => {
    const { api } = clienteGravando(200, { url: 'não é url' });
    await expect(imprimirEnvio(api, 'p1')).rejects.toMatchObject({ tipo: 'contrato' });
  });
});

describe('acoesEnvio', () => {
  const nada = { comprar: false, tentarDeNovo: false, imprimir: false, cancelar: false };

  it('por estado, com permissão e pedido apto', () => {
    expect(acoesEnvio(null, true, true)).toEqual({ ...nada, comprar: true });
    const esperado: Record<string, Partial<typeof nada>> = {
      cancelado: { comprar: true },
      falhou: { tentarDeNovo: true },
      comprado: { cancelar: true },
      gerado: { imprimir: true, cancelar: true },
    };
    // Etiqueta coerente com cada estado do envio (as combinações ficam nos testes abaixo).
    const etiqueta: Partial<Record<string, EstadoEtiqueta>> = {
      comprado: 'comprada',
      gerado: 'gerada',
      cancelamento_solicitado: 'gerada',
      cancelado: 'cancelada',
      postado: 'postada',
      entregue: 'entregue',
      nao_entregue: 'nao_entregue',
    };
    for (const estado of estadoEnvioSchema.options) {
      const envio = { estado, etiquetas: etiquetas(etiqueta[estado] ?? 'pendente') };
      expect(acoesEnvio(envio, true, true), estado).toEqual({
        ...nada,
        ...esperado[estado],
      });
    }
  });

  it('sem envios.gerir: nada', () => {
    expect(acoesEnvio(null, true, false)).toEqual(nada);
    for (const estado of estadoEnvioSchema.options) {
      expect(acoesEnvio({ estado, etiquetas: etiquetas('gerada') }, true, false)).toEqual(nada);
    }
  });

  it('pedido não apto: não compra nem tenta de novo, mas imprime e cancela', () => {
    expect(acoesEnvio(null, false, true)).toEqual(nada);
    expect(acoesEnvio({ estado: 'falhou', etiquetas: etiquetas('pendente') }, false, true)).toEqual(
      nada,
    );
    expect(acoesEnvio({ estado: 'gerado', etiquetas: etiquetas('gerada') }, false, true)).toEqual({
      ...nada,
      imprimir: true,
      cancelar: true,
    });
  });

  it('falhou: cancela só com etiqueta no provedor e nenhuma postada', () => {
    const acoes = (...estados: EstadoEtiqueta[]) =>
      acoesEnvio({ estado: 'falhou', etiquetas: etiquetas(...estados) }, true, true);
    const tentar = { ...nada, tentarDeNovo: true };
    expect(acoes('pendente', 'pendente')).toEqual(tentar);
    expect(acoes('no_carrinho')).toEqual({ ...tentar, cancelar: true });
    expect(acoes('gerada', 'pendente')).toEqual({ ...tentar, cancelar: true });
    expect(acoes('postada', 'pendente')).toEqual(tentar);
    // Cancelada junto de outra no provedor: a API recusa a nova tentativa.
    expect(acoes('cancelada', 'comprada')).toEqual({ ...nada, cancelar: true });
    expect(acoes('cancelada', 'postada')).toEqual(nada);
    expect(acoes('cancelada')).toEqual(tentar);
  });

  it('postado ou não entregue: imprime só com etiqueta gerada; entregue nunca', () => {
    for (const estado of ['postado', 'nao_entregue'] as const) {
      expect(
        acoesEnvio({ estado, etiquetas: etiquetas('postada', 'gerada') }, true, true),
        estado,
      ).toEqual({ ...nada, imprimir: true });
      expect(
        acoesEnvio({ estado, etiquetas: etiquetas('postada', 'comprada') }, true, true),
        estado,
      ).toEqual(nada);
    }
    expect(
      acoesEnvio({ estado: 'entregue', etiquetas: etiquetas('entregue') }, true, true),
    ).toEqual(nada);
  });
});

describe('volumesAPostar', () => {
  it('conta as pagas e não postadas, só depois da primeira postagem', () => {
    const lista = etiquetas('postada', 'gerada', 'comprada', 'cancelada');
    expect(volumesAPostar({ estado: 'postado', etiquetas: lista })).toBe(2);
    expect(volumesAPostar({ estado: 'nao_entregue', etiquetas: lista })).toBe(2);
    expect(volumesAPostar({ estado: 'postado', etiquetas: etiquetas('postada') })).toBe(0);
    expect(volumesAPostar({ estado: 'gerado', etiquetas: etiquetas('gerada') })).toBe(0);
  });
});

describe('SELO_ENVIO', () => {
  it('todo estado tem selo, menos o cancelado', () => {
    for (const estado of estadoEnvioSchema.options) {
      if (estado === 'cancelado') expect(SELO_ENVIO[estado]).toBeNull();
      else expect(SELO_ENVIO[estado], estado).toBeTruthy();
    }
  });
});

describe('envioTerminou', () => {
  it('saiu de solicitado ou de cancelamento_solicitado', () => {
    expect(envioTerminou({ estado: 'solicitado' }, { estado: 'gerado' })).toBe(true);
    expect(envioTerminou({ estado: 'solicitado' }, { estado: 'falhou' })).toBe(true);
    expect(envioTerminou({ estado: 'cancelamento_solicitado' }, { estado: 'cancelado' })).toBe(
      true,
    );
    expect(envioTerminou({ estado: 'cancelamento_solicitado' }, { estado: 'gerado' })).toBe(true);
  });

  it('ainda esperando, sem envio ou antes fora da espera', () => {
    expect(envioTerminou({ estado: 'solicitado' }, { estado: 'solicitado' })).toBe(false);
    expect(envioTerminou({ estado: 'solicitado' }, null)).toBe(false);
    expect(envioTerminou({ estado: 'gerado' }, { estado: 'cancelado' })).toBe(false);
  });
});

describe('mensagens', () => {
  it('erro: código conhecido, desconhecido e nulo', () => {
    expect(mensagemErroEnvio('saldo_insuficiente')).toBe(
      'Saldo insuficiente na carteira do Melhor Envio. Recarregue a carteira e tente de novo.',
    );
    expect(mensagemErroEnvio('cancelamento_recusado')).toContain('postada');
    expect(mensagemErroEnvio('reautorizar')).toContain('Integrações');
    expect(mensagemErroEnvio('xyz_novo')).toBe('Falha na etiqueta (código xyz_novo).');
    expect(mensagemErroEnvio('toString')).toBe('Falha na etiqueta (código toString).');
    expect(mensagemErroEnvio(null)).toBe('Falha na etiqueta.');
  });

  it('etiqueta_cancelada: o que fazer depende das outras etiquetas', () => {
    const texto = (...estados: EstadoEtiqueta[]) =>
      mensagemErroDoEnvio({ erroCodigo: 'etiqueta_cancelada', etiquetas: etiquetas(...estados) });
    expect(texto('cancelada', 'postada', 'gerada')).toContain('na sua conta do Melhor Envio');
    expect(texto('cancelada', 'gerada')).toContain('Cancele as etiquetas e compre de novo.');
    expect(texto('cancelada')).toContain('Tente de novo.');
    // Os outros códigos não mudam.
    expect(
      mensagemErroDoEnvio({ erroCodigo: 'sem_confirmacao', etiquetas: etiquetas('gerada') }),
    ).toBe(mensagemErroEnvio('sem_confirmacao'));
  });

  it('conflito: motivo conhecido e corpo fora do esperado', () => {
    const corpo = { mensagem: 'x', motivo: 'servico_obrigatorio' };
    expect(motivoConflitoEnvio(corpo)).toBe('servico_obrigatorio');
    expect(mensagemConflitoEnvio(corpo)).toBe('Escolha o serviço de frete da etiqueta.');
    expect(mensagemConflitoEnvio({ mensagem: 'x', motivo: 'outro' })).toBe(
      'O envio mudou. Confira a situação atual.',
    );
    expect(motivoConflitoEnvio('texto')).toBeNull();
  });
});

describe('validarChaveNfe', () => {
  it('aceita a chave com ou sem pontuação', () => {
    expect(validarChaveNfe(CHAVE_VALIDA)).toBeNull();
    expect(validarChaveNfe(CHAVE_VALIDA.replace(/(\d{4})/g, '$1 '))).toBeNull();
  });

  it('recusa vazia, curta e com dígito errado', () => {
    expect(validarChaveNfe('  ')).toBe('Informe a chave de acesso da NF-e.');
    expect(validarChaveNfe('1234')).toBe('Chave da NF-e inválida.');
    expect(validarChaveNfe(`${CHAVE_VALIDA.slice(0, 43)}5`)).toBe('Chave da NF-e inválida.');
  });
});
