import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  lojaVitrineSchema,
  temaPainelRespostaSchema,
  type Tema,
  type TemaPainelResposta,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { comoVitrine, hostDaLoja } from '../apoio/vitrine.js';

// Tema fase 1 (plano da etapa 4, fatia 3): rascunho, publicação, vitrine e isolamento entre lojas.
// Só as derivadas públicas entram na resposta da vitrine: base fictícia, nada é baixado.
process.env.IMAGENS_URL_PUBLICA = 'https://imagens.teste/bucket';

const { aurora, brisa } = SEMENTE.lojas;
const A = aurora.id;
const B = brisa.id;
const donoA = SEMENTE.lojistas.donoAurora.id;
const donoB = SEMENTE.lojistas.donoBrisa.id;
const operadorA = SEMENTE.lojistas.operadorAurora.id;

let app: NestFastifyApplication;
let poolApp: pg.Pool;

async function pedir(
  metodo: 'GET' | 'PUT' | 'POST',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = comoLojista(donoA, A),
) {
  return app.inject({ method: metodo, url, headers, ...(payload !== undefined && { payload }) });
}

async function lerTema(headers?: Record<string, string>): Promise<TemaPainelResposta> {
  const resposta = await pedir('GET', '/painel/tema', undefined, headers);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return temaPainelRespostaSchema.parse(resposta.json());
}

async function salvar(tema: Tema, revisao: number, headers?: Record<string, string>) {
  return pedir('PUT', '/painel/tema/rascunho', { tema, revisao }, headers);
}

async function publicar(revisao: number, headers?: Record<string, string>) {
  return pedir('POST', '/painel/tema/publicar', { revisao }, headers);
}

/** Salva e publica, devolvendo o estado final. */
async function salvarEPublicar(tema: Tema): Promise<TemaPainelResposta> {
  const atual = await lerTema();
  const salvo = await salvar(tema, atual.revisao);
  expect(salvo.statusCode, salvo.body).toBe(200);
  const { revisao } = temaPainelRespostaSchema.parse(salvo.json());
  const publicado = await publicar(revisao);
  expect(publicado.statusCode, publicado.body).toBe(200);
  return temaPainelRespostaSchema.parse(publicado.json());
}

async function vitrine(subdominio: string) {
  const host = hostDaLoja(subdominio);
  const resposta = await app.inject({
    method: 'GET',
    url: '/vitrine/loja',
    headers: comoVitrine(host, 'GET', '/vitrine/loja'),
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return lojaVitrineSchema.parse(resposta.json());
}

async function criarImagem(
  tenantId: string,
  status: 'processando' | 'pronta',
  larguras: number[] = status === 'pronta' ? [320, 800] : [],
): Promise<string> {
  return naLoja(poolApp, tenantId, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into imagens_loja (tenant_id, status, tipo_original, tamanho_bytes, larguras)
       values ($1, $2, 'image/png', 1000, $3) returning id`,
      [tenantId, status, larguras],
    );
    return rows[0]!.id;
  });
}

function comCor(base: Tema, primaria: string): Tema {
  return { ...base, cores: { ...base.cores, primaria, textoSobrePrimaria: '#ffffff' } };
}

beforeAll(async () => {
  app = await criarApp();
  poolApp = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 2 });
});

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
});

describe('tema: rascunho e publicação', () => {
  it('a semente publica o tema das duas lojas, sem alterações pendentes', async () => {
    const temaB = await lerTema(comoLojista(donoB, B));
    expect(temaB.versao).toBeGreaterThanOrEqual(1);
    expect(temaB.publicado).not.toBeNull();
    expect(temaB.alteracoesPendentes).toBe(false);
  });

  it('salvar o rascunho não muda a vitrine; publicar muda, com versão, evento e auditoria', async () => {
    const antes = await lerTema();
    const vitrineAntes = await vitrine(aurora.subdominio);

    const novo = comCor(antes.rascunho, '#7a1f5c');
    const salvo = await salvar(novo, antes.revisao);
    expect(salvo.statusCode, salvo.body).toBe(200);
    const rascunho = temaPainelRespostaSchema.parse(salvo.json());
    expect(rascunho.revisao).toBe(antes.revisao + 1);
    expect(rascunho.alteracoesPendentes).toBe(true);
    expect(rascunho.versao).toBe(antes.versao);
    expect((await vitrine(aurora.subdominio)).tema).toEqual(vitrineAntes.tema);

    const resposta = await publicar(rascunho.revisao);
    expect(resposta.statusCode, resposta.body).toBe(200);
    const publicado = temaPainelRespostaSchema.parse(resposta.json());
    expect(publicado.versao).toBe(antes.versao + 1);
    expect(publicado.publicado?.cores.primaria).toBe('#7a1f5c');
    expect(publicado.alteracoesPendentes).toBe(false);

    const loja = await vitrine(aurora.subdominio);
    expect(loja.tema.cores.primaria).toBe('#7a1f5c');
    expect(loja.tema.versao).toBe(publicado.versao);

    const registros = await naLoja(poolApp, A, async (c) => ({
      versoes: (
        await c.query('select versao from temas_loja_versoes where versao = $1', [publicado.versao])
      ).rowCount,
      eventos: (
        await c.query(
          "select dados from outbox_eventos where tipo = 'tema.publicado' and chave_idempotencia = $1",
          [`tema.publicado:${publicado.versao}`],
        )
      ).rows,
      publicacao: (
        await c.query(
          "select ator_id, dados from auditoria_loja where acao = 'tema.publicado' and alvo = $1",
          [`tema:v${publicado.versao}`],
        )
      ).rows,
      rascunho: (
        await c.query(
          "select ator_id, dados from auditoria_loja where acao = 'tema.rascunho_salvo' and (dados->>'revisao')::int = $1",
          [rascunho.revisao],
        )
      ).rows,
    }));
    expect(registros.versoes).toBe(1);
    expect(registros.eventos).toEqual([{ dados: { versao: publicado.versao } }]);
    // Quem publicou fica só na auditoria (o histórico do tema não guarda dado pessoal).
    expect(registros.publicacao).toEqual([{ ator_id: donoA, dados: { versao: publicado.versao } }]);
    expect(registros.rascunho).toEqual([{ ator_id: donoA, dados: { revisao: rascunho.revisao } }]);
  });

  it('publicar a mesma revisão de novo não cria versão', async () => {
    const atual = await salvarEPublicar(comCor((await lerTema()).rascunho, '#2d4a22'));
    const repetido = await publicar(atual.revisao);
    expect(repetido.statusCode).toBe(200);
    expect(temaPainelRespostaSchema.parse(repetido.json()).versao).toBe(atual.versao);
  });

  it('revisão desatualizada responde 409 ao salvar e ao publicar', async () => {
    const atual = await lerTema();
    expect((await salvar(atual.rascunho, atual.revisao - 1)).statusCode).toBe(409);
    expect((await publicar(atual.revisao + 1)).statusCode).toBe(409);
  });

  it('dois salvamentos simultâneos na mesma revisão: um passa, o outro recebe 409', async () => {
    const atual = await lerTema();
    const respostas = await Promise.all([
      salvar(comCor(atual.rascunho, '#3b3b98'), atual.revisao),
      salvar(comCor(atual.rascunho, '#6d214f'), atual.revisao),
    ]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('tema inválido é recusado (contraste, fonte fora da lista, campo extra)', async () => {
    const atual = await lerTema();
    const base = atual.rascunho;
    const invalidos: unknown[] = [
      { ...base, cores: { ...base.cores, texto: base.cores.fundo } },
      { ...base, fonteTexto: 'comic-sans' },
      { ...base, css: 'body { display: none }' },
      {
        ...base,
        banners: [
          {
            imagemId: randomUUID(),
            titulo: null,
            subtitulo: null,
            textoAlternativo: null,
            link: { tipo: 'url', url: 'https://fora.exemplo' },
          },
        ],
      },
    ];
    for (const tema of invalidos) {
      const resposta = await pedir('PUT', '/painel/tema/rascunho', {
        tema,
        revisao: atual.revisao,
      });
      expect(resposta.statusCode, JSON.stringify(tema)).toBe(400);
    }
  });
});

describe('tema: imagens', () => {
  it('imagem de outra loja ou inexistente é recusada (422)', async () => {
    const atual = await lerTema();
    const daBrisa = await criarImagem(B, 'pronta');
    for (const id of [daBrisa, randomUUID()]) {
      const resposta = await salvar({ ...atual.rascunho, logoImagemId: id }, atual.revisao);
      expect(resposta.statusCode, resposta.body).toBe(422);
    }
  });

  it('imagem em processamento (ou pronta sem versões) vai ao rascunho, mas não é publicada', async () => {
    for (const imagem of [
      await criarImagem(A, 'processando'),
      await criarImagem(A, 'pronta', []),
    ]) {
      const atual = await lerTema();
      const salvo = await salvar({ ...atual.rascunho, logoImagemId: imagem }, atual.revisao);
      expect(salvo.statusCode, salvo.body).toBe(200);
      const { revisao } = temaPainelRespostaSchema.parse(salvo.json());
      expect((await publicar(revisao)).statusCode).toBe(422);
    }
  });

  it('logo e banners prontos saem na vitrine com as URLs; imagem excluída some', async () => {
    const logo = await criarImagem(A, 'pronta');
    const banner = await criarImagem(A, 'pronta');
    const base = (await lerTema()).rascunho;
    await salvarEPublicar({
      ...base,
      logoImagemId: logo,
      banners: [
        {
          imagemId: banner,
          titulo: 'Coleção de verão',
          subtitulo: null,
          textoAlternativo: 'Modelo com vestido florido',
          link: { tipo: 'categoria', slug: 'vestidos' },
        },
      ],
    });

    const loja = await vitrine(aurora.subdominio);
    expect(loja.tema.logo?.versoes.map((v) => v.url)).toEqual([
      `https://imagens.teste/bucket/publico/lojas/${A}/aparencia/${logo}-v1-320.webp`,
      `https://imagens.teste/bucket/publico/lojas/${A}/aparencia/${logo}-v1-800.webp`,
    ]);
    expect(loja.tema.banners).toHaveLength(1);
    expect(loja.tema.banners[0]).toMatchObject({
      titulo: 'Coleção de verão',
      link: { tipo: 'categoria', slug: 'vestidos' },
    });
    expect(JSON.stringify(loja.tema)).not.toContain('imagemId');

    await naLoja(poolApp, A, (c) =>
      c.query('update imagens_loja set excluido_em = now() where id = any($1)', [[logo, banner]]),
    );
    const depois = await vitrine(aurora.subdominio);
    expect(depois.tema.logo).toBeNull();
    expect(depois.tema.banners).toEqual([]);
  });
});

describe('tema: permissões e isolamento entre lojas', () => {
  it('operador lê o tema, mas não salva nem publica (403)', async () => {
    const comoOperador = comoLojista(operadorA, A);
    const atual = await lerTema(comoOperador);
    expect((await salvar(atual.rascunho, atual.revisao, comoOperador)).statusCode).toBe(403);
    expect((await publicar(atual.revisao, comoOperador)).statusCode).toBe(403);
  });

  it('o tema da Aurora nunca aparece na Brisa (painel e vitrine)', async () => {
    const brisaAntes = await vitrine(brisa.subdominio);
    // Sem imagens: as do teste anterior foram excluídas (e o rascunho com elas é recusado).
    const base = { ...(await lerTema()).rascunho, logoImagemId: null, banners: [] };
    await salvarEPublicar(comCor(base, '#0b6e4f'));

    const temaB = await lerTema(comoLojista(donoB, B));
    expect(temaB.publicado?.cores.primaria).not.toBe('#0b6e4f');
    expect((await vitrine(brisa.subdominio)).tema).toEqual(brisaAntes.tema);
    // O dono da Brisa não troca de loja pelo cabeçalho: a sessão não tem vínculo com a Aurora.
    expect((await pedir('GET', '/painel/tema', undefined, comoLojista(donoB, A))).statusCode).toBe(
      403,
    );
  });
});
