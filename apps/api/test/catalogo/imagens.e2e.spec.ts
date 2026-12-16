import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  envioImagemRespostaSchema,
  imagemRespostaSchema,
  produtoPainelRespostaSchema,
  type EnvioImagemResposta,
  type ImagemResposta,
} from '@ecommerce/contratos';
import type { Queue } from 'bullmq';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { ARMAZENAMENTO, type Armazenamento } from '../../src/infra/armazenamento/armazenamento.js';
import { caminhoOriginal } from '../../src/infra/armazenamento/caminhos.js';
import { FILA_IMAGENS, idJobImagem } from '../../src/infra/filas/filas.js';
import { ImagensProcessamentoService } from '../../src/modules/catalogo/imagens-processamento.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoLojista, criarApp } from '../apoio/app.js';

/*
 * Envio de imagens contra o MinIO do compose (infra/: docker compose up -d minio minio-init).
 * Sem o MinIO no ar, a suíte é pulada. Valores padrão = os do compose de desenvolvimento.
 */
const ENDPOINT = process.env.E2E_ARMAZENAMENTO_ENDPOINT ?? 'http://localhost:9000';
const BUCKET = process.env.E2E_ARMAZENAMENTO_BUCKET ?? 'ecommerce-dev';
process.env.ARMAZENAMENTO_ENDPOINT = ENDPOINT;
process.env.ARMAZENAMENTO_ENDPOINT_PUBLICO = ENDPOINT;
process.env.ARMAZENAMENTO_BUCKET = BUCKET;
process.env.ARMAZENAMENTO_CHAVE_ACESSO =
  process.env.E2E_ARMAZENAMENTO_CHAVE_ACESSO ?? 'api_ecommerce';
process.env.ARMAZENAMENTO_CHAVE_SECRETA =
  process.env.E2E_ARMAZENAMENTO_CHAVE_SECRETA ?? 'armazenamento_dev';
process.env.IMAGENS_URL_PUBLICA = `${ENDPOINT}/${BUCKET}`;

const minioNoAr = await fetch(`${ENDPOINT}/minio/health/live`, {
  signal: AbortSignal.timeout(2_000),
})
  .then((r) => r.ok)
  .catch(() => false);

const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;
const donoA = SEMENTE.lojistas.donoAurora.id;
const donoB = SEMENTE.lojistas.donoBrisa.id;

let app: NestFastifyApplication;
let worker: INestApplicationContext;
let produtoId: string;

async function pedir(
  metodo: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = comoLojista(donoA, A),
) {
  return app.inject({ method: metodo, url, headers, ...(payload !== undefined && { payload }) });
}

async function solicitar(corpo: Buffer, tipo = 'image/png'): Promise<EnvioImagemResposta> {
  const resposta = await pedir('POST', `/painel/produtos/${produtoId}/imagens/envio`, {
    tipo,
    tamanhoBytes: corpo.length,
  });
  expect(resposta.statusCode, resposta.body).toBe(201);
  return envioImagemRespostaSchema.parse(resposta.json());
}

function enviar(envio: EnvioImagemResposta, corpo: Buffer, cabecalhos = envio.cabecalhos) {
  const { 'content-length': _tamanho, ...demais } = Object.fromEntries(
    Object.entries(cabecalhos).map(([k, v]) => [k.toLowerCase(), v]),
  );
  void _tamanho; // o fetch calcula o Content-Length pelo corpo
  return fetch(envio.url, { method: 'PUT', headers: demais, body: new Uint8Array(corpo) });
}

async function confirmar(imagemId: string): Promise<ImagemResposta> {
  const resposta = await pedir('POST', `/painel/imagens/${imagemId}/confirmar`);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return imagemRespostaSchema.parse(resposta.json());
}

/** Espera o worker levar a imagem a um estado final. */
async function aguardar(imagemId: string): Promise<ImagemResposta> {
  const limite = Date.now() + 25_000;
  for (;;) {
    const resposta = await pedir('GET', `/painel/produtos/${produtoId}`);
    const imagem = produtoPainelRespostaSchema
      .parse(resposta.json())
      .imagens.find((i) => i.id === imagemId);
    if (imagem && (imagem.status === 'pronta' || imagem.status === 'falhou')) return imagem;
    if (Date.now() > limite) throw new Error(`imagem ainda em ${imagem?.status ?? 'nada'}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

function png(largura: number, altura: number): Promise<Buffer> {
  return sharp({
    create: { width: largura, height: altura, channels: 3, background: '#3366cc' },
  })
    .png()
    .toBuffer();
}

describe.skipIf(!minioNoAr)('imagens do produto (MinIO + worker)', () => {
  beforeAll(async () => {
    app = await criarApp();
    const configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
    const modulo = await Test.createTestingModule({
      imports: [WorkerModule.registrar(configuracao)],
    }).compile();
    modulo.useLogger(false);
    // Contexto sem HTTP: só os consumidores das filas (como o processo do worker).
    worker = await modulo.init();

    const resposta = await pedir('POST', '/painel/produtos', {
      nome: `Blusa ${randomUUID().slice(0, 6)}`,
    });
    expect(resposta.statusCode, resposta.body).toBe(201);
    produtoId = produtoPainelRespostaSchema.parse(resposta.json()).id;
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
  });

  it('envio por PUT assinado, confirmação e 3 versões WebP sem metadados', async () => {
    const original = await sharp(await png(2000, 1500))
      .withMetadata({ exif: { IFD0: { Copyright: 'teste-gps' } } })
      .jpeg()
      .toBuffer();
    const envio = await solicitar(original, 'image/jpeg');
    expect(envio.metodo).toBe('PUT');
    expect((await enviar(envio, original)).ok).toBe(true);

    const confirmada = await confirmar(envio.imagemId);
    expect(confirmada.status).toBe('processando');

    const pronta = await aguardar(envio.imagemId);
    expect(pronta.status).toBe('pronta');
    expect(pronta.versoes.map((v) => v.largura)).toEqual([320, 800, 1600]);
    for (const versao of pronta.versoes) {
      expect(versao.url).toContain(`/publico/lojas/${A}/`);
      const arquivo = await fetch(versao.url);
      expect(arquivo.status).toBe(200);
      expect(arquivo.headers.get('cache-control')).toContain('immutable');
      const meta = await sharp(Buffer.from(await arquivo.arrayBuffer())).metadata();
      expect(meta).toMatchObject({ format: 'webp', width: versao.largura });
      expect(meta.exif).toBeUndefined();
    }

    // O original nunca é público.
    const urlOriginal = pronta.versoes[0]!.url.replace(
      /\/publico\/(.*)-320\.webp$/,
      '/originais/$1',
    );
    expect((await fetch(urlOriginal)).status).toBe(403);
    expect((await fetch(`${ENDPOINT}/${BUCKET}/?list-type=2`)).status).toBe(403);
  });

  it('confirmar duas vezes gera um único job de processamento', async () => {
    const corpo = await png(400, 300);
    const envio = await solicitar(corpo);
    expect((await enviar(envio, corpo)).ok).toBe(true);
    await confirmar(envio.imagemId);
    await confirmar(envio.imagemId);
    expect((await aguardar(envio.imagemId)).status).toBe('pronta');

    const fila = app.get<Queue>(FILA_IMAGENS);
    const jobs = await fila.getJobs(['completed', 'active', 'waiting', 'delayed', 'failed']);
    const processar = jobs.filter(
      (j) =>
        j.name === 'processar' && (j.data as { imagemId?: string }).imagemId === envio.imagemId,
    );
    expect(processar).toHaveLength(1);
  });

  it('PUT com corpo de tamanho diferente do assinado é recusado pelo armazenamento', async () => {
    const corpo = await png(400, 300);
    const envio = await solicitar(corpo);
    const maior = Buffer.concat([corpo, Buffer.alloc(1024)]);
    expect((await enviar(envio, maior)).ok).toBe(false);
    // Nada chegou: confirmar responde 422.
    const resposta = await pedir('POST', `/painel/imagens/${envio.imagemId}/confirmar`);
    expect(resposta.statusCode).toBe(422);
  });

  it('SVG declarado como PNG e imagem acima do limite de pixels terminam em "falhou"', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    );
    const bomba = await png(6_500, 6_500); // 42 MP: acima do limite de 40 MP, poucos KB
    for (const corpo of [svg, bomba]) {
      const envio = await solicitar(corpo);
      expect((await enviar(envio, corpo)).ok).toBe(true);
      await confirmar(envio.imagemId);
      const final = await aguardar(envio.imagemId);
      expect(final.status).toBe('falhou');
      expect(final.versoes).toEqual([]);
    }
  });

  it('envio não confirmado expira: a imagem sai do produto', async () => {
    const corpo = await png(200, 200);
    const envio = await solicitar(corpo);
    await worker
      .get(ContextoRequisicao)
      .executar(
        { requestId: 'teste-expirar', tenantId: A, ator: { tipo: 'sistema', id: null }, ip: null },
        () =>
          worker
            .get(ImagensProcessamentoService)
            .expirar({ tenantId: A, imagemId: envio.imagemId, versao: 1 }),
      );
    const produto = produtoPainelRespostaSchema.parse(
      (await pedir('GET', `/painel/produtos/${produtoId}`)).json(),
    );
    expect(produto.imagens.some((i) => i.id === envio.imagemId)).toBe(false);
  });

  it('PUT feito depois de apagar a imagem: a limpeza final remove o original', async () => {
    const corpo = await png(150, 150);
    const envio = await solicitar(corpo);
    const apagada = await pedir('DELETE', `/painel/imagens/${envio.imagemId}`);
    expect(apagada.statusCode).toBe(204);
    // Espera a limpeza imediata terminar: o PUT vem depois dela.
    const fila = app.get<Queue>(FILA_IMAGENS);
    const dadosJob = { tenantId: A, imagemId: envio.imagemId, versao: 1 };
    const limite = Date.now() + 15_000;
    while ((await fila.getJob(idJobImagem('apagar', dadosJob)))?.finishedOn === undefined) {
      if (Date.now() > limite) throw new Error('limpeza imediata não terminou');
      await new Promise((r) => setTimeout(r, 200));
    }
    expect((await enviar(envio, corpo)).ok).toBe(true); // a URL ainda vale

    const armazenamento = worker.get<Armazenamento>(ARMAZENAMENTO);
    const caminho = caminhoOriginal({
      tenantId: A,
      produtoId,
      imagemId: envio.imagemId,
      versao: 1,
    });
    expect(await armazenamento.metadados(caminho)).not.toBeNull();
    // O job "expirar" (ou o "apagar" atrasado) encontra a imagem excluída e apaga o original.
    await worker
      .get(ContextoRequisicao)
      .executar(
        { requestId: 'teste-limpeza', tenantId: A, ator: { tipo: 'sistema', id: null }, ip: null },
        () =>
          worker
            .get(ImagensProcessamentoService)
            .expirar({ tenantId: A, imagemId: envio.imagemId, versao: 1 }),
      );
    expect(await armazenamento.metadados(caminho)).toBeNull();

    const finais = (await fila.getJobs(['delayed'])).filter(
      (j) => j.name === 'apagar' && (j.data as { imagemId?: string }).imagemId === envio.imagemId,
    );
    expect(finais).toHaveLength(1);
  });

  it('PATCH com corpo vazio não falha', async () => {
    const corpo = await png(120, 120);
    const envio = await solicitar(corpo);
    const resposta = await pedir('PATCH', `/painel/imagens/${envio.imagemId}`, {});
    expect(resposta.statusCode, resposta.body).toBe(200);
  });

  it('isolamento: a loja B não pede envio, confirma, altera nem apaga imagem da A (404)', async () => {
    const corpo = await png(100, 100);
    const envio = await solicitar(corpo);
    const comoB = comoLojista(donoB, B);
    const tentativas = [
      pedir(
        'POST',
        `/painel/produtos/${produtoId}/imagens/envio`,
        { tipo: 'image/png', tamanhoBytes: 10 },
        comoB,
      ),
      pedir(
        'POST',
        `/painel/imagens/${envio.imagemId}/substituir`,
        { tipo: 'image/png', tamanhoBytes: 10 },
        comoB,
      ),
      pedir('POST', `/painel/imagens/${envio.imagemId}/confirmar`, undefined, comoB),
      pedir('PATCH', `/painel/imagens/${envio.imagemId}`, { ordem: 9 }, comoB),
      pedir('DELETE', `/painel/imagens/${envio.imagemId}`, undefined, comoB),
    ];
    for (const resposta of await Promise.all(tentativas)) {
      expect(resposta.statusCode, resposta.body).toBe(404);
    }
    // A imagem da A segue intacta.
    const produto = produtoPainelRespostaSchema.parse(
      (await pedir('GET', `/painel/produtos/${produtoId}`)).json(),
    );
    expect(produto.imagens.find((i) => i.id === envio.imagemId)).toMatchObject({
      status: 'enviando',
      ordem: expect.any(Number) as number,
    });
  });
});
