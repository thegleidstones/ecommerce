import { TEMA_PADRAO, type Tema } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import {
  caminhosEnvioAparencia,
  enviarImagemAparencia,
  estiloValido,
  imagemEmUso,
  mesmoTema,
  pedidoDeEnvioAparencia,
  pendenciasDoTema,
  problemasContraste,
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
