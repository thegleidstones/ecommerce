import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import { cabecalhosParaEnvio, enviarImagem, pedidoDeEnvio } from './imagens';

const PRODUTO = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const IMAGEM = '7c6b5a4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d';

describe('cabecalhosParaEnvio', () => {
  it('deixa o Content-Length para o navegador', () => {
    expect(
      cabecalhosParaEnvio({
        'Content-Type': 'image/webp',
        'Content-Length': '123',
        'x-amz-a': '1',
      }),
    ).toEqual([
      ['Content-Type', 'image/webp'],
      ['x-amz-a', '1'],
    ]);
  });
});

describe('pedidoDeEnvio', () => {
  it('valida tipo e tamanho pelo contrato', () => {
    expect(pedidoDeEnvio({ type: 'image/png', size: 1000 })).toEqual({
      ok: true,
      entrada: { tipo: 'image/png', tamanhoBytes: 1000 },
    });
    expect(pedidoDeEnvio({ type: 'image/gif', size: 1000 })).toMatchObject({ ok: false });
    expect(pedidoDeEnvio({ type: 'image/png', size: 16 * 1024 * 1024 })).toEqual({
      ok: false,
      mensagem: 'A imagem pode ter até 15 MB.',
    });
  });
});

describe('enviarImagem', () => {
  it('pede a URL, envia o arquivo e confirma', async () => {
    const chamadas: string[] = [];
    const buscar = vi.fn<typeof fetch>((url, init) => {
      const caminho = new URL(url instanceof Request ? url.url : url.toString()).pathname;
      chamadas.push(`${init?.method} ${caminho}`);
      const corpo = caminho.endsWith('/envio')
        ? {
            imagemId: IMAGEM,
            metodo: 'PUT',
            url: 'https://r2.exemplo.test/assinada',
            cabecalhos: { 'Content-Type': 'image/png' },
            expiraEm: '2026-12-16T12:00:00.000Z',
          }
        : {
            id: IMAGEM,
            status: 'processando',
            ordem: 0,
            textoAlternativo: null,
            opcaoValorId: null,
            versoes: [],
          };
      return Promise.resolve(new Response(JSON.stringify(corpo), { status: 200 }));
    });
    const api = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
    const enviar = vi.fn(() => Promise.resolve());
    const arquivo = new File(['x'], 'foto.png', { type: 'image/png' });

    const imagem = await enviarImagem({ api, enviar }, { produtoId: PRODUTO }, arquivo, {
      tipo: 'image/png',
      tamanhoBytes: 1,
    });

    expect(imagem.status).toBe('processando');
    expect(chamadas).toEqual([
      `POST /painel/produtos/${PRODUTO}/imagens/envio`,
      `POST /painel/imagens/${IMAGEM}/confirmar`,
    ]);
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://r2.exemplo.test/assinada' }),
      arquivo,
      undefined,
    );
  });
});
