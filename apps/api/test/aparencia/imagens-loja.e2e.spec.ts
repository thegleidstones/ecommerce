import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  envioImagemRespostaSchema,
  imagemAparenciaRespostaSchema,
  LIMITE_IMAGENS_APARENCIA,
  listaImagensAparenciaRespostaSchema,
  lojaVitrineSchema,
  TEMA_PADRAO,
  temaPainelRespostaSchema,
  type EnvioImagemResposta,
  type ImagemAparenciaResposta,
  type Tema,
} from '@ecommerce/contratos';
import pg from 'pg';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { ARMAZENAMENTO, type Armazenamento } from '../../src/infra/armazenamento/armazenamento.js';
import { caminhoOriginalLoja } from '../../src/infra/armazenamento/caminhos.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { ImagensLojaProcessamentoService } from '../../src/modules/aparencia/imagens-loja-processamento.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { comoVitrine, hostDaLoja } from '../apoio/vitrine.js';

/*
 * Imagens da aparência (4c, fatia 2) contra o MinIO do compose (infra/: docker compose up -d minio
 * minio-init). Sem o MinIO no ar, a suíte é pulada. Loja própria: o tema dela é alterado aqui sem
 * correr com o e2e do tema (que usa a Aurora).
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

const AURORA = SEMENTE.lojas.aurora.id;
const donoAurora = SEMENTE.lojistas.donoAurora.id;

let app: NestFastifyApplication;
let worker: INestApplicationContext;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let loja: string;
let subdominio: string;
let dono: string;
let operador: string;

async function pedir(
  metodo: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = comoLojista(dono, loja),
) {
  return app.inject({ method: metodo, url, headers, ...(payload !== undefined && { payload }) });
}

async function solicitar(corpo: Buffer, tipo = 'image/png'): Promise<EnvioImagemResposta> {
  const resposta = await pedir('POST', '/painel/aparencia/imagens/envio', {
    tipo,
    tamanhoBytes: corpo.length,
  });
  expect(resposta.statusCode, resposta.body).toBe(201);
  expect(resposta.headers['cache-control']).toBe('no-store');
  return envioImagemRespostaSchema.parse(resposta.json());
}

function enviar(envio: EnvioImagemResposta, corpo: Buffer) {
  const { 'content-length': _tamanho, ...demais } = Object.fromEntries(
    Object.entries(envio.cabecalhos).map(([k, v]) => [k.toLowerCase(), v]),
  );
  void _tamanho; // o fetch calcula o Content-Length pelo corpo
  return fetch(envio.url, { method: 'PUT', headers: demais, body: new Uint8Array(corpo) });
}

async function confirmar(imagemId: string): Promise<ImagemAparenciaResposta> {
  const resposta = await pedir('POST', `/painel/aparencia/imagens/${imagemId}/confirmar`);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return imagemAparenciaRespostaSchema.parse(resposta.json());
}

async function listar(headers?: Record<string, string>): Promise<ImagemAparenciaResposta[]> {
  const resposta = await pedir('GET', '/painel/aparencia/imagens', undefined, headers);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return listaImagensAparenciaRespostaSchema.parse(resposta.json()).itens;
}

/** Espera o worker levar a imagem a um estado final. */
async function aguardar(imagemId: string): Promise<ImagemAparenciaResposta> {
  const limite = Date.now() + 25_000;
  for (;;) {
    const imagem = (await listar()).find((i) => i.id === imagemId);
    if (imagem && (imagem.status === 'pronta' || imagem.status === 'falhou')) return imagem;
    if (Date.now() > limite) throw new Error(`imagem ainda em ${imagem?.status ?? 'nada'}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Envia, confirma e espera ficar pronta. */
async function imagemPronta(largura = 900, altura = 300): Promise<ImagemAparenciaResposta> {
  const corpo = await png(largura, altura);
  const envio = await solicitar(corpo);
  expect((await enviar(envio, corpo)).ok).toBe(true);
  await confirmar(envio.imagemId);
  const pronta = await aguardar(envio.imagemId);
  expect(pronta.status).toBe('pronta');
  return pronta;
}

function png(largura: number, altura: number): Promise<Buffer> {
  return sharp({
    create: { width: largura, height: altura, channels: 3, background: '#cc3366' },
  })
    .png()
    .toBuffer();
}

async function salvarTema(tema: Tema): Promise<number> {
  const atual = temaPainelRespostaSchema.parse((await pedir('GET', '/painel/tema')).json());
  const salvo = await pedir('PUT', '/painel/tema/rascunho', { tema, revisao: atual.revisao });
  expect(salvo.statusCode, salvo.body).toBe(200);
  return temaPainelRespostaSchema.parse(salvo.json()).revisao;
}

async function salvarEPublicar(tema: Tema): Promise<void> {
  const revisao = await salvarTema(tema);
  const publicado = await pedir('POST', '/painel/tema/publicar', { revisao });
  expect(publicado.statusCode, publicado.body).toBe(200);
}

async function vitrine() {
  const host = hostDaLoja(subdominio);
  const resposta = await app.inject({
    method: 'GET',
    url: '/vitrine/loja',
    headers: comoVitrine(host, 'GET', '/vitrine/loja'),
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return lojaVitrineSchema.parse(resposta.json());
}

function noWorker(nome: string, fn: (s: ImagensLojaProcessamentoService) => Promise<void>) {
  return worker
    .get(ContextoRequisicao)
    .executar(
      { requestId: nome, tenantId: loja, ator: { tipo: 'sistema', id: null }, ip: null },
      () => fn(worker.get(ImagensLojaProcessamentoService)),
    );
}

async function novoUsuario(nome: string): Promise<string> {
  const id = randomUUID();
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    id,
    nome,
    `${id}@teste.local`,
  ]);
  return id;
}

describe.skipIf(!minioNoAr)('imagens da aparência (MinIO + worker)', () => {
  beforeAll(async () => {
    app = await criarApp();
    const configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
    const modulo = await Test.createTestingModule({
      imports: [WorkerModule.registrar(configuracao)],
    }).compile();
    modulo.useLogger(false);
    worker = await modulo.init();

    const { urlApp, urlPlataforma } = inject('bancoE2E');
    poolApp = new pg.Pool({ connectionString: urlApp, max: 2 });
    poolPlataforma = new pg.Pool({ connectionString: urlPlataforma, max: 2 });
    subdominio = `aparencia-${randomUUID().slice(0, 8)}`;
    const { rows } = await poolPlataforma.query<{ id: string }>(
      `insert into tenants (nome, subdominio, documento, status)
       values ('Loja aparência', $1, '11222333000181', 'ativa') returning id`,
      [subdominio],
    );
    loja = rows[0]!.id;
    dono = await novoUsuario('Dono');
    operador = await novoUsuario('Operador');
    for (const [usuario, papel] of [
      [dono, 'dono'],
      [operador, 'operador'],
    ] as const) {
      await naLoja(poolPlataforma, loja, (c) =>
        c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
          loja,
          usuario,
          papel,
        ]),
      );
    }
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
    await poolApp?.end();
    await poolPlataforma?.end();
  });

  it('envio, confirmação e 3 versões WebP sem metadados, sob a pasta da loja', async () => {
    const original = await sharp(await png(2000, 800))
      .withMetadata({ exif: { IFD0: { Copyright: 'teste-gps' } } })
      .jpeg()
      .toBuffer();
    const envio = await solicitar(original, 'image/jpeg');
    expect((await enviar(envio, original)).ok).toBe(true);
    expect((await confirmar(envio.imagemId)).status).toBe('processando');

    const pronta = await aguardar(envio.imagemId);
    expect(pronta.status).toBe('pronta');
    expect(pronta.versoes.map((v) => v.largura)).toEqual([320, 800, 1600]);
    for (const versao of pronta.versoes) {
      expect(versao.url).toContain(`/publico/lojas/${loja}/aparencia/${envio.imagemId}-v1-`);
      const arquivo = await fetch(versao.url);
      expect(arquivo.status).toBe(200);
      const meta = await sharp(Buffer.from(await arquivo.arrayBuffer())).metadata();
      expect(meta).toMatchObject({ format: 'webp', width: versao.largura });
      expect(meta.exif).toBeUndefined();
    }
    // O original nunca é público.
    const urlOriginal = `${ENDPOINT}/${BUCKET}/${caminhoOriginalLoja({ tenantId: loja, imagemId: envio.imagemId, versao: 1 })}`;
    expect((await fetch(urlOriginal)).status).toBe(403);
  });

  it('confirmar antes do envio responde 422; SVG declarado como PNG termina em "falhou"', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    );
    const envio = await solicitar(svg);
    const cedo = await pedir('POST', `/painel/aparencia/imagens/${envio.imagemId}/confirmar`);
    expect(cedo.statusCode).toBe(422);

    expect((await enviar(envio, svg)).ok).toBe(true);
    await confirmar(envio.imagemId);
    const final = await aguardar(envio.imagemId);
    expect(final.status).toBe('falhou');
    expect(final.versoes).toEqual([]);
    // Confirmar de novo uma imagem que falhou: 409 (envie de novo).
    const deNovo = await pedir('POST', `/painel/aparencia/imagens/${envio.imagemId}/confirmar`);
    expect(deNovo.statusCode).toBe(409);
  });

  it('troca de arquivo gera a versão 2 e apaga os arquivos da 1', async () => {
    const v1 = await imagemPronta(600, 200);
    const corpo = await png(700, 250);
    const resposta = await pedir('POST', `/painel/aparencia/imagens/${v1.id}/substituir`, {
      tipo: 'image/png',
      tamanhoBytes: corpo.length,
    });
    expect(resposta.statusCode, resposta.body).toBe(201);
    const envio = envioImagemRespostaSchema.parse(resposta.json());
    expect((await enviar(envio, corpo)).ok).toBe(true);
    await confirmar(v1.id);
    const v2 = await aguardar(v1.id);
    expect(v2.status).toBe('pronta');
    expect(v2.versoes[0]!.url).toContain(`${v1.id}-v2-`);
    expect((await fetch(v1.versoes[0]!.url)).ok).toBe(false);
  });

  it('envio não confirmado expira: a imagem sai da lista', async () => {
    const corpo = await png(200, 200);
    const envio = await solicitar(corpo);
    await noWorker('teste-expirar', (s) =>
      s.expirar({ tenantId: loja, imagemId: envio.imagemId, versao: 1 }),
    );
    expect((await listar()).some((i) => i.id === envio.imagemId)).toBe(false);
  });

  it(`no máximo ${LIMITE_IMAGENS_APARENCIA} imagens por loja (422)`, async () => {
    const atuais = (await listar()).length;
    const extras = await naLoja(poolApp, loja, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into imagens_loja (tenant_id, status, tipo_original, tamanho_bytes)
         select $1, 'falhou', 'image/png', 10 from generate_series(1, $2) returning id`,
        [loja, LIMITE_IMAGENS_APARENCIA - atuais],
      );
      return rows.map((r) => r.id);
    });
    try {
      const resposta = await pedir('POST', '/painel/aparencia/imagens/envio', {
        tipo: 'image/png',
        tamanhoBytes: 10,
      });
      expect(resposta.statusCode, resposta.body).toBe(422);
    } finally {
      await naLoja(poolApp, loja, (c) =>
        c.query('update imagens_loja set excluido_em = now() where id = any($1)', [extras]),
      );
    }
  });

  it('imagem no tema: exclusão bloqueada (409) no rascunho e no publicado, liberada depois', async () => {
    const logo = await imagemPronta(800, 200);
    const apagar = () => pedir('DELETE', `/painel/aparencia/imagens/${logo.id}`);
    const trocar = () =>
      pedir('POST', `/painel/aparencia/imagens/${logo.id}/substituir`, {
        tipo: 'image/png',
        tamanhoBytes: 10,
      });

    // Só no rascunho: não apaga.
    await salvarTema({ ...TEMA_PADRAO, logoImagemId: logo.id });
    expect((await apagar()).statusCode).toBe(409);

    // Publicado: a vitrine recebe as versões; não apaga nem troca o arquivo.
    await salvarEPublicar({ ...TEMA_PADRAO, logoImagemId: logo.id });
    const naVitrine = (await vitrine()).tema.logo;
    expect(naVitrine?.versoes.map((v) => v.url)).toEqual(logo.versoes.map((v) => v.url));
    expect((await apagar()).statusCode).toBe(409);
    expect((await trocar()).statusCode).toBe(409);

    // Fora do rascunho, mas ainda publicado: continua bloqueada.
    await salvarTema({ ...TEMA_PADRAO, logoImagemId: null });
    expect((await apagar()).statusCode).toBe(409);

    // Publicado sem ela: apaga, e o worker remove os arquivos.
    await salvarEPublicar({ ...TEMA_PADRAO, logoImagemId: null });
    const resposta = await apagar();
    expect(resposta.statusCode, resposta.body).toBe(204);
    expect((await listar()).some((i) => i.id === logo.id)).toBe(false);
    await noWorker('teste-apagar', (s) =>
      s.apagar({ tenantId: loja, imagemId: logo.id, versao: 1 }),
    );
    expect((await fetch(logo.versoes[0]!.url)).ok).toBe(false);

    // Excluída, não volta ao tema.
    const atual = temaPainelRespostaSchema.parse((await pedir('GET', '/painel/tema')).json());
    const salvo = await pedir('PUT', '/painel/tema/rascunho', {
      tema: { ...TEMA_PADRAO, logoImagemId: logo.id },
      revisao: atual.revisao,
    });
    expect(salvo.statusCode).toBe(422);
  });

  it('operador lista, mas não envia, troca nem apaga (403)', async () => {
    const comoOperador = comoLojista(operador, loja);
    const id = randomUUID();
    expect(
      (await pedir('GET', '/painel/aparencia/imagens', undefined, comoOperador)).statusCode,
    ).toBe(200);
    const tentativas = await Promise.all([
      pedir(
        'POST',
        '/painel/aparencia/imagens/envio',
        { tipo: 'image/png', tamanhoBytes: 10 },
        comoOperador,
      ),
      pedir(
        'POST',
        `/painel/aparencia/imagens/${id}/substituir`,
        { tipo: 'image/png', tamanhoBytes: 10 },
        comoOperador,
      ),
      pedir('POST', `/painel/aparencia/imagens/${id}/confirmar`, undefined, comoOperador),
      pedir('DELETE', `/painel/aparencia/imagens/${id}`, undefined, comoOperador),
    ]);
    for (const resposta of tentativas) expect(resposta.statusCode).toBe(403);
  });

  it('isolamento: outra loja não lista, confirma, troca nem apaga a imagem (404)', async () => {
    const corpo = await png(100, 100);
    const envio = await solicitar(corpo);
    const comoAurora = comoLojista(donoAurora, AURORA);
    expect((await listar(comoAurora)).some((i) => i.id === envio.imagemId)).toBe(false);
    const tentativas = await Promise.all([
      pedir(
        'POST',
        `/painel/aparencia/imagens/${envio.imagemId}/substituir`,
        { tipo: 'image/png', tamanhoBytes: 10 },
        comoAurora,
      ),
      pedir('POST', `/painel/aparencia/imagens/${envio.imagemId}/confirmar`, undefined, comoAurora),
      pedir('DELETE', `/painel/aparencia/imagens/${envio.imagemId}`, undefined, comoAurora),
    ]);
    for (const resposta of tentativas) expect(resposta.statusCode, resposta.body).toBe(404);
    // Intacta na loja dona.
    expect((await listar()).find((i) => i.id === envio.imagemId)).toMatchObject({
      status: 'enviando',
    });
    // O tema da Aurora não aceita a imagem desta loja.
    const temaAurora = temaPainelRespostaSchema.parse(
      (await pedir('GET', '/painel/tema', undefined, comoAurora)).json(),
    );
    const salvo = await pedir(
      'PUT',
      '/painel/tema/rascunho',
      {
        tema: { ...temaAurora.rascunho, logoImagemId: envio.imagemId },
        revisao: temaAurora.revisao,
      },
      comoAurora,
    );
    expect(salvo.statusCode).toBe(422);
  });

  it('caminhos do envio sempre com a loja do contexto', async () => {
    const armazenamento = worker.get<Armazenamento>(ARMAZENAMENTO);
    const corpo = await png(50, 50);
    const envio = await solicitar(corpo);
    expect(new URL(envio.url).pathname).toContain(`/originais/lojas/${loja}/aparencia/`);
    expect((await enviar(envio, corpo)).ok).toBe(true);
    const caminho = caminhoOriginalLoja({ tenantId: loja, imagemId: envio.imagemId, versao: 1 });
    expect(await armazenamento.metadados(caminho)).not.toBeNull();
    // Apagar logo depois do PUT: a limpeza remove o original.
    expect((await pedir('DELETE', `/painel/aparencia/imagens/${envio.imagemId}`)).statusCode).toBe(
      204,
    );
    await noWorker('teste-limpeza', (s) =>
      s.apagar({ tenantId: loja, imagemId: envio.imagemId, versao: 1 }),
    );
    expect(await armazenamento.metadados(caminho)).toBeNull();
  });
});
