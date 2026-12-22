import { categoriaRespostaSchema, listaCategoriasRespostaSchema } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi, ErroApi, montarConsulta } from './api.js';

const LOJA = '0b8f8c7e-5d8a-4f4e-9f61-2f1d8c1a7b10';
const CATEGORIA = {
  id: '6f2c1a9e-3b4d-4c8e-9a1f-7d2e5b8c0a11',
  nome: 'Camisetas',
  slug: 'camisetas',
  categoriaPaiId: null,
  ordem: 0,
};

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function preparar(resposta: () => Response | Promise<Response>, loja: string | null = LOJA) {
  const buscar = vi.fn<typeof fetch>(() => Promise.resolve(resposta()));
  const aoNaoAutenticado = vi.fn();
  const cliente = criarClienteApi({
    baseUrl: 'https://api.exemplo.test',
    buscar,
    lerLoja: () => loja,
    aoNaoAutenticado,
  });
  return { cliente, buscar, aoNaoAutenticado };
}

function chamada(buscar: ReturnType<typeof preparar>['buscar']) {
  const [url, init] = buscar.mock.calls[0]!;
  return { url: url instanceof Request ? url.url : url.toString(), init: init! };
}

describe('cliente da API', () => {
  it('envia cookie, cabeçalho x-loja e devolve o corpo validado', async () => {
    const { cliente, buscar } = preparar(() => respostaJson({ itens: [CATEGORIA] }));
    const dados = await cliente.requisitar('/painel/categorias', listaCategoriasRespostaSchema);
    expect(dados.itens[0]?.nome).toBe('Camisetas');
    const { url, init } = chamada(buscar);
    expect(url).toBe('https://api.exemplo.test/painel/categorias');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>)['x-loja']).toBe(LOJA);
    expect(init.body).toBeUndefined();
  });

  it('não envia x-loja quando nenhuma loja foi escolhida', async () => {
    const { cliente, buscar } = preparar(() => respostaJson({ itens: [] }), null);
    await cliente.requisitar('/painel/categorias', listaCategoriasRespostaSchema);
    expect((chamada(buscar).init.headers as Record<string, string>)['x-loja']).toBeUndefined();
  });

  it('serializa o corpo em JSON e monta a consulta sem campos vazios', async () => {
    const { cliente, buscar } = preparar(() => respostaJson(CATEGORIA, 201));
    await cliente.requisitar('/painel/categorias', categoriaRespostaSchema, {
      metodo: 'POST',
      corpo: { nome: 'Camisetas' },
      consulta: { q: 'azul', status: undefined, pagina: 2, vazio: '' },
    });
    const { url, init } = chamada(buscar);
    expect(url).toBe('https://api.exemplo.test/painel/categorias?q=azul&pagina=2');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"nome":"Camisetas"}');
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });

  it('aceita 204 sem corpo em executar', async () => {
    const { cliente } = preparar(() => new Response(null, { status: 204 }));
    await expect(
      cliente.executar('/painel/categorias/x', { metodo: 'DELETE' }),
    ).resolves.toBeUndefined();
  });

  it('rejeita resposta fora do contrato', async () => {
    const { cliente } = preparar(() => respostaJson({ itens: [{ id: 'nao-e-uuid' }] }));
    const erro = await cliente
      .requisitar('/painel/categorias', listaCategoriasRespostaSchema)
      .catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroApi);
    expect((erro as ErroApi).tipo).toBe('contrato');
  });

  it('expõe status, mensagem e corpo do erro', async () => {
    const corpo = { mensagem: 'Já existe uma categoria com este endereço (slug).' };
    const { cliente } = preparar(() => respostaJson(corpo, 409));
    const erro = (await cliente
      .requisitar('/painel/categorias', listaCategoriasRespostaSchema)
      .catch((e: unknown) => e)) as ErroApi;
    expect(erro.status).toBe(409);
    expect(erro.message).toBe(corpo.mensagem);
    expect(erro.corpo).toEqual(corpo);
  });

  it('lê as pendências do 422 de publicação', async () => {
    const corpo = { mensagem: 'Para publicar...', pendencias: ['peso', 'dimensoes'] };
    const { cliente } = preparar(() => respostaJson(corpo, 422));
    const erro = (await cliente
      .executar('/painel/produtos/x', { metodo: 'PATCH' })
      .catch((e: unknown) => e)) as ErroApi;
    expect(erro.pendencias).toEqual(['peso', 'dimensoes']);
  });

  it('lê os problemas de validação do 400', async () => {
    const corpo = {
      mensagem: 'Dados inválidos.',
      problemas: [{ campo: 'nome', mensagem: 'Muito curto' }],
    };
    const { cliente } = preparar(() => respostaJson(corpo, 400));
    const erro = (await cliente
      .executar('/x', { metodo: 'POST', corpo: {} })
      .catch((e: unknown) => e)) as ErroApi;
    expect(erro.problemas).toEqual([{ campo: 'nome', mensagem: 'Muito curto' }]);
    expect(erro.pendencias).toBeUndefined();
  });

  it('troca a mensagem padrão do Nest por uma em português', async () => {
    const { cliente } = preparar(() =>
      respostaJson({ statusCode: 404, message: 'Not Found' }, 404),
    );
    const erro = (await cliente.executar('/x').catch((e: unknown) => e)) as ErroApi;
    expect(erro.message).toBe('Não encontrado.');
  });

  it('401 chama o redirecionamento para /entrar', async () => {
    const { cliente, aoNaoAutenticado } = preparar(() => respostaJson({ message: 'x' }, 401));
    await expect(cliente.executar('/painel/auth/sessao')).rejects.toBeInstanceOf(ErroApi);
    expect(aoNaoAutenticado).toHaveBeenCalledOnce();
  });

  it('401 não redireciona quando a tela pede (login)', async () => {
    const { cliente, aoNaoAutenticado } = preparar(() =>
      respostaJson({ statusCode: 401, message: 'E-mail ou senha incorretos.' }, 401),
    );
    const erro = (await cliente
      .executar('/painel/auth/entrar', { metodo: 'POST', corpo: {}, semRedirecionar: true })
      .catch((e: unknown) => e)) as ErroApi;
    expect(erro.message).toBe('E-mail ou senha incorretos.');
    expect(aoNaoAutenticado).not.toHaveBeenCalled();
  });

  it('falha de rede vira erro tipado', async () => {
    const buscar = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('failed to fetch')));
    const cliente = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
    const erro = (await cliente.executar('/x').catch((e: unknown) => e)) as ErroApi;
    expect(erro.tipo).toBe('rede');
    expect(erro.status).toBe(0);
  });

  it('sem URL da API configurada, falha sem chamar o fetch', async () => {
    const buscar = vi.fn<typeof fetch>();
    const cliente = criarClienteApi({ baseUrl: undefined, buscar });
    await expect(cliente.executar('/x')).rejects.toBeInstanceOf(ErroApi);
    expect(buscar).not.toHaveBeenCalled();
  });
});

describe('acesso assistido', () => {
  const ENCERRADO = {
    mensagem: 'O acesso de suporte terminou.',
    motivo: 'acesso_assistido_encerrado',
  };

  function comAcesso(corpo: unknown, status: number, acesso: string | null) {
    const buscar = vi.fn<typeof fetch>(() => Promise.resolve(respostaJson(corpo, status)));
    const aoAcessoEncerrado = vi.fn();
    const cliente = criarClienteApi({
      baseUrl: 'https://api.exemplo.test',
      buscar,
      lerAcessoAssistido: () => acesso,
      aoAcessoEncerrado,
    });
    return { cliente, buscar, aoAcessoEncerrado };
  }

  it('só envia o cabeçalho quando há acesso', async () => {
    for (const acesso of [LOJA, null]) {
      const { cliente, buscar } = comAcesso({}, 200, acesso);
      await cliente.executar('/painel/loja');
      const { init } = chamada(buscar);
      expect(new Headers(init.headers).get('x-acesso-assistido')).toBe(acesso);
    }
  });

  it('o 403 do acesso encerrado chama o tratamento; um 403 comum, não', async () => {
    const encerrado = comAcesso(ENCERRADO, 403, LOJA);
    await expect(encerrado.cliente.executar('/x')).rejects.toMatchObject({ status: 403 });
    expect(encerrado.aoAcessoEncerrado).toHaveBeenCalledOnce();

    const comum = comAcesso({ statusCode: 403, message: 'Forbidden' }, 403, LOJA);
    await expect(comum.cliente.executar('/x')).rejects.toMatchObject({ status: 403 });
    expect(comum.aoAcessoEncerrado).not.toHaveBeenCalled();
  });
});

describe('montarConsulta', () => {
  it('ignora valores vazios', () => {
    expect(montarConsulta({ a: undefined, b: null, c: '' })).toBe('');
    expect(montarConsulta({ q: 'calça jeans' })).toBe('?q=cal%C3%A7a+jeans');
  });
});
