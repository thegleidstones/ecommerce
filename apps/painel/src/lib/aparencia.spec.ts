import { TEMA_PADRAO, type Tema } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import {
  buscarVersaoTema,
  caminhosEnvioAparencia,
  enviarImagemAparencia,
  estiloValido,
  imagemEmUso,
  listarVersoesTema,
  mesmoTema,
  pedidoDeEnvioAparencia,
  pendenciasDoTema,
  problemasContraste,
  restaurarVersaoTema,
  textoConfirmarRestaurar,
  textoImagensRemovidas,
} from './aparencia';
import { criarClienteApi } from './api';

const LOGO = '1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const BANNER = '2b6b5a4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d';
const OUTRA = '3c6b5a4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d';

const banner = (imagemId: string) => ({
  imagemId,
  titulo: null,
  subtitulo: null,
  textoAlternativo: null,
  link: null,
});

const TEMA: Tema = { ...TEMA_PADRAO, logoImagemId: LOGO, banners: [banner(BANNER)] };

const versao = { largura: 480, url: 'https://cdn.exemplo.test/a.webp' };

describe('problemasContraste', () => {
  it('calcula a razão de cada par e marca os insuficientes', () => {
    const pares = problemasContraste({
      fundo: '#ffffff',
      texto: '#1f2328',
      primaria: '#eeeeee',
      textoSobrePrimaria: '#ffffff',
    });
    expect(pares.map((p) => [p.texto, p.fundo, p.ok])).toEqual([
      ['texto', 'fundo', true],
      ['textoSobrePrimaria', 'primaria', false],
      ['primaria', 'fundo', false],
    ]);
    expect(pares[0]!.razao).toBeGreaterThan(15);
  });

  it('não calcula enquanto a cor está incompleta', () => {
    const [par] = problemasContraste({ ...TEMA_PADRAO.cores, texto: '#12' });
    expect(par).toMatchObject({ razao: null, ok: false });
  });
});

describe('estiloValido', () => {
  it('devolve o recorte de estilo só quando ele passa no contrato', () => {
    expect(estiloValido(TEMA)).toEqual({
      cores: TEMA.cores,
      fonteTitulos: 'sistema',
      fonteTexto: 'sistema',
      raioBorda: 'suave',
    });
    expect(estiloValido({ ...TEMA, cores: { ...TEMA.cores, texto: '#ffffff' } })).toBeNull();
    expect(estiloValido(null)).toBeNull();
  });
});

describe('imagemEmUso', () => {
  it('diz em qual tema a imagem aparece', () => {
    const temas = { emEdicao: TEMA, rascunho: TEMA_PADRAO, publicado: { ...TEMA, banners: [] } };
    expect(imagemEmUso(LOGO, temas)).toEqual({ emEdicao: true, rascunho: false, publicado: true });
    expect(imagemEmUso(BANNER, temas)).toEqual({
      emEdicao: true,
      rascunho: false,
      publicado: false,
    });
    expect(imagemEmUso(OUTRA, { ...temas, publicado: null })).toEqual({
      emEdicao: false,
      rascunho: false,
      publicado: false,
    });
  });
});

describe('pendenciasDoTema', () => {
  it('aponta imagens ausentes, não prontas ou sem versões', () => {
    expect(pendenciasDoTema(TEMA, [])).toEqual([
      { imagemId: LOGO, onde: 'logo', situacao: 'ausente' },
      { imagemId: BANNER, onde: { banner: 1 }, situacao: 'ausente' },
    ]);
    expect(
      pendenciasDoTema(TEMA, [
        { id: LOGO, status: 'pronta', versoes: [versao] },
        { id: BANNER, status: 'falhou', versoes: [] },
      ]),
    ).toEqual([{ imagemId: BANNER, onde: { banner: 1 }, situacao: 'falhou' }]);
    expect(
      pendenciasDoTema(TEMA, [
        { id: LOGO, status: 'pronta', versoes: [] },
        { id: BANNER, status: 'pronta', versoes: [versao] },
      ]),
    ).toEqual([{ imagemId: LOGO, onde: 'logo', situacao: 'processando' }]);
  });

  it('tema sem imagens não tem pendências', () => {
    expect(pendenciasDoTema(TEMA_PADRAO, [])).toEqual([]);
  });
});

describe('mesmoTema', () => {
  it('ignora a ordem das chaves, não a dos banners', () => {
    const invertido = Object.fromEntries(Object.entries(TEMA).reverse());
    expect(mesmoTema(TEMA, invertido)).toBe(true);
    expect(mesmoTema(TEMA, { ...TEMA, banners: [...TEMA.banners, banner(OUTRA)] })).toBe(false);
    const dois = { ...TEMA, banners: [banner(BANNER), banner(OUTRA)] };
    expect(mesmoTema(dois, { ...TEMA, banners: [banner(OUTRA), banner(BANNER)] })).toBe(false);
  });
});

describe('envio de imagens da aparência', () => {
  it('monta os caminhos de nova imagem e de substituição', () => {
    expect(caminhosEnvioAparencia({ nova: true }).solicitar).toBe(
      '/painel/aparencia/imagens/envio',
    );
    const troca = caminhosEnvioAparencia({ substituirImagemId: LOGO });
    expect(troca.solicitar).toBe(`/painel/aparencia/imagens/${LOGO}/substituir`);
    expect(troca.confirmar(LOGO)).toBe(`/painel/aparencia/imagens/${LOGO}/confirmar`);
  });

  it('valida o arquivo só com tipo e tamanho', () => {
    expect(pedidoDeEnvioAparencia({ type: 'image/webp', size: 10 })).toEqual({
      ok: true,
      entrada: { tipo: 'image/webp', tamanhoBytes: 10 },
    });
    expect(pedidoDeEnvioAparencia({ type: 'image/gif', size: 10 })).toEqual({
      ok: false,
      mensagem: 'Use imagens JPEG, PNG ou WebP.',
    });
  });

  it('pede a URL, envia o arquivo e confirma', async () => {
    const chamadas: string[] = [];
    const buscar = vi.fn<typeof fetch>((url, init) => {
      const caminho = new URL(url instanceof Request ? url.url : url.toString()).pathname;
      chamadas.push(`${init?.method} ${caminho}`);
      const corpo = caminho.endsWith('/envio')
        ? {
            imagemId: BANNER,
            metodo: 'PUT',
            url: 'https://r2.exemplo.test/assinada',
            cabecalhos: { 'Content-Type': 'image/png' },
            expiraEm: '2026-12-17T12:00:00.000Z',
          }
        : {
            id: BANNER,
            status: 'processando',
            versoes: [],
            criadoEm: '2026-12-17T11:00:00.000Z',
          };
      return Promise.resolve(new Response(JSON.stringify(corpo), { status: 200 }));
    });
    const api = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
    const enviar = vi.fn(() => Promise.resolve());
    const arquivo = new File(['x'], 'banner.png', { type: 'image/png' });
    const progresso = vi.fn();

    const imagem = await enviarImagemAparencia(
      { api, enviar },
      { nova: true },
      arquivo,
      { tipo: 'image/png', tamanhoBytes: 1 },
      progresso,
    );

    expect(imagem).toMatchObject({ id: BANNER, status: 'processando' });
    expect(chamadas).toEqual([
      'POST /painel/aparencia/imagens/envio',
      `POST /painel/aparencia/imagens/${BANNER}/confirmar`,
    ]);
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://r2.exemplo.test/assinada' }),
      arquivo,
      progresso,
    );
  });
});

describe('histórico do tema', () => {
  const resumo = {
    versao: 2,
    publicadoEm: '2026-12-17T11:00:00.000Z',
    atual: false,
    imagensIndisponiveis: 0,
    valida: true,
  };
  const painel = {
    rascunho: TEMA_PADRAO,
    revisao: 4,
    publicado: TEMA_PADRAO,
    versao: 3,
    publicadoEm: '2026-12-17T11:00:00.000Z',
    alteracoesPendentes: true,
  };

  function apiFalsa(corpo: unknown) {
    const chamadas: { metodo: string | undefined; url: URL; corpo: unknown }[] = [];
    const buscar = vi.fn<typeof fetch>((url, init) => {
      chamadas.push({
        metodo: init?.method,
        url: new URL(url instanceof Request ? url.url : url.toString()),
        corpo: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(new Response(JSON.stringify(corpo), { status: 200 }));
    });
    return { api: criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar }), chamadas };
  }

  it('lista as versões da página pedida, 10 por página', async () => {
    const { api, chamadas } = apiFalsa({ itens: [resumo], total: 1, pagina: 2, porPagina: 10 });
    const lista = await listarVersoesTema(api, 2);
    expect(lista.itens).toEqual([resumo]);
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.metodo ?? 'GET').toBe('GET');
    expect(chamadas[0]!.url.pathname).toBe('/painel/tema/versoes');
    expect(Object.fromEntries(chamadas[0]!.url.searchParams)).toEqual({
      pagina: '2',
      porPagina: '10',
    });
  });

  it('busca uma versão com o tema', async () => {
    const { api, chamadas } = apiFalsa({ ...resumo, tema: TEMA });
    const versao = await buscarVersaoTema(api, 2);
    expect(versao.tema).toEqual(TEMA);
    expect(chamadas[0]!.url.pathname).toBe('/painel/tema/versoes/2');
  });

  it('restaura mandando a revisão vista', async () => {
    const { api, chamadas } = apiFalsa({ ...painel, imagensRemovidas: { logo: true, banners: 0 } });
    const resposta = await restaurarVersaoTema(api, 2, 4);
    expect(resposta.imagensRemovidas).toEqual({ logo: true, banners: 0 });
    expect(chamadas[0]).toMatchObject({ metodo: 'POST', corpo: { revisao: 4 } });
    expect(chamadas[0]!.url.pathname).toBe('/painel/tema/versoes/2/restaurar');
  });

  it('explica as imagens que saíram ao restaurar', () => {
    expect(textoImagensRemovidas({ logo: false, banners: 0 })).toBeNull();
    expect(textoImagensRemovidas({ logo: true, banners: 0 })).toBe(
      'O logo saiu porque a imagem foi excluída.',
    );
    expect(textoImagensRemovidas({ logo: false, banners: 1 })).toBe(
      '1 banner saiu porque a imagem foi excluída.',
    );
    expect(textoImagensRemovidas({ logo: false, banners: 3 })).toBe(
      '3 banners saíram porque as imagens foram excluídas.',
    );
    expect(textoImagensRemovidas({ logo: true, banners: 2 })).toBe(
      'O logo e 2 banners saíram porque as imagens foram excluídas.',
    );
  });

  it('avisa no confirm o que se perde ao restaurar', () => {
    const simples = textoConfirmarRestaurar(5, false, false);
    expect(simples).toContain('versão 5');
    expect(simples).toContain('A loja só muda quando você publicar.');
    expect(simples).not.toContain('perdidas');
    expect(simples).not.toContain('substituído');

    const comTudo = textoConfirmarRestaurar(5, true, true);
    expect(comTudo).toContain('As mudanças não salvas nesta tela serão perdidas.');
    expect(comTudo).toContain('O rascunho salvo e ainda não publicado será substituído.');
  });
});
