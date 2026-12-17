import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  listaVersoesTemaRespostaSchema,
  lojaVitrineSchema,
  restaurarVersaoTemaRespostaSchema,
  TEMA_PADRAO,
  temaPainelRespostaSchema,
  versaoTemaRespostaSchema,
  type Tema,
  type TemaPainelResposta,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { comoVitrine, hostDaLoja } from '../apoio/vitrine.js';

/*
 * Histórico do tema (4c, fatia 3): listar, abrir e restaurar publicações. Lojas próprias: os e2e
 * rodam em paralelo no mesmo banco, e o do tema mexe na Aurora. Imagens prontas são criadas direto
 * no banco (sem MinIO): só as URLs públicas importam, com base fictícia.
 */
process.env.IMAGENS_URL_PUBLICA = 'https://imagens.teste/bucket';

let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;

interface LojaTeste {
  id: string;
  subdominio: string;
  dono: string;
  leitor: string;
}
let A: LojaTeste;
let B: LojaTeste;

async function novoUsuario(nome: string): Promise<string> {
  const id = randomUUID();
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    id,
    nome,
    `${id}@teste.local`,
  ]);
  return id;
}

async function novaLoja(nome: string): Promise<LojaTeste> {
  const subdominio = `historico-${randomUUID().slice(0, 8)}`;
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ($1, $2, '11222333000181', 'ativa') returning id`,
    [nome, subdominio],
  );
  const id = rows[0]!.id;
  const dono = await novoUsuario('Dono');
  const leitor = await novoUsuario('Leitor');
  for (const [usuario, papel] of [
    [dono, 'dono'],
    [leitor, 'somente_leitura'],
  ] as const) {
    await naLoja(poolPlataforma, id, (c) =>
      c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
        id,
        usuario,
        papel,
      ]),
    );
  }
  return { id, subdominio, dono, leitor };
}

function comoDono(loja: LojaTeste = A) {
  return comoLojista(loja.dono, loja.id);
}

async function pedir(
  metodo: 'GET' | 'PUT' | 'POST',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = comoDono(),
) {
  return app.inject({ method: metodo, url, headers, ...(payload !== undefined && { payload }) });
}

async function lerTema(): Promise<TemaPainelResposta> {
  const resposta = await pedir('GET', '/painel/tema');
  expect(resposta.statusCode, resposta.body).toBe(200);
  return temaPainelRespostaSchema.parse(resposta.json());
}

async function salvarEPublicar(tema: Tema): Promise<TemaPainelResposta> {
  const salvo = await pedir('PUT', '/painel/tema/rascunho', {
    tema,
    revisao: (await lerTema()).revisao,
  });
  expect(salvo.statusCode, salvo.body).toBe(200);
  const { revisao } = temaPainelRespostaSchema.parse(salvo.json());
  const publicado = await pedir('POST', '/painel/tema/publicar', { revisao });
  expect(publicado.statusCode, publicado.body).toBe(200);
  return temaPainelRespostaSchema.parse(publicado.json());
}

async function listar(consulta = '', headers?: Record<string, string>) {
  const resposta = await pedir('GET', `/painel/tema/versoes${consulta}`, undefined, headers);
  expect(resposta.statusCode, resposta.body).toBe(200);
  expect(resposta.headers['cache-control']).toBe('no-store');
  return listaVersoesTemaRespostaSchema.parse(resposta.json());
}

function restaurar(versao: number | string, revisao: number, headers?: Record<string, string>) {
  return pedir('POST', `/painel/tema/versoes/${versao}/restaurar`, { revisao }, headers);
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

async function imagemPronta(tenantId: string): Promise<string> {
  return naLoja(poolApp, tenantId, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into imagens_loja (tenant_id, status, tipo_original, tamanho_bytes, larguras)
       values ($1, 'pronta', 'image/png', 1000, '{320,800}') returning id`,
      [tenantId],
    );
    return rows[0]!.id;
  });
}

function comCor(primaria: string, base: Tema = TEMA_PADRAO): Tema {
  return { ...base, cores: { ...base.cores, primaria, textoSobrePrimaria: '#ffffff' } };
}

const CORES = ['#7a1f5c', '#2d4a22', '#3b3b98'] as const;

beforeAll(async () => {
  app = await criarApp();
  const { urlApp, urlPlataforma } = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: urlApp, max: 2 });
  poolPlataforma = new pg.Pool({ connectionString: urlPlataforma, max: 2 });
  A = await novaLoja('Loja histórico A');
  B = await novaLoja('Loja histórico B');
});

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
});

describe('histórico do tema', () => {
  it('sem publicações, a lista vem vazia', async () => {
    expect(await listar()).toEqual({ itens: [], total: 0, pagina: 1, porPagina: 20 });
  });

  it('lista da mais nova para a mais antiga, com a atual marcada e paginação', async () => {
    for (const cor of CORES) await salvarEPublicar(comCor(cor));

    const lista = await listar();
    expect(lista.total).toBe(3);
    expect(lista.itens.map((v) => [v.versao, v.atual])).toEqual([
      [3, true],
      [2, false],
      [1, false],
    ]);
    expect(lista.itens.every((v) => v.valida && v.imagensIndisponiveis === 0)).toBe(true);

    const pagina1 = await listar('?porPagina=2');
    expect(pagina1.itens.map((v) => v.versao)).toEqual([3, 2]);
    expect(pagina1.total).toBe(3);
    const pagina2 = await listar('?porPagina=2&pagina=2');
    expect(pagina2.itens.map((v) => v.versao)).toEqual([1]);
    expect(pagina2.total).toBe(3);
  });

  it('abre uma versão com o tema', async () => {
    const resposta = await pedir('GET', '/painel/tema/versoes/1');
    expect(resposta.statusCode, resposta.body).toBe(200);
    expect(resposta.headers['cache-control']).toBe('no-store');
    const v1 = versaoTemaRespostaSchema.parse(resposta.json());
    expect(v1).toMatchObject({ versao: 1, atual: false, valida: true, imagensIndisponiveis: 0 });
    expect(v1.tema).toEqual(comCor(CORES[0]));
  });

  it('restaurar copia a versão para o rascunho; a vitrine só muda ao publicar', async () => {
    const antes = await lerTema();
    const resposta = await restaurar(1, antes.revisao);
    expect(resposta.statusCode, resposta.body).toBe(200);
    const restaurado = restaurarVersaoTemaRespostaSchema.parse(resposta.json());
    expect(restaurado.rascunho).toEqual(comCor(CORES[0]));
    expect(restaurado.revisao).toBe(antes.revisao + 1);
    expect(restaurado.alteracoesPendentes).toBe(true);
    expect(restaurado.versao).toBe(3);
    expect(restaurado.publicado?.cores.primaria).toBe(CORES[2]);
    expect(restaurado.imagensRemovidas).toEqual({ logo: false, banners: 0 });
    expect((await vitrine(A.subdominio)).tema.cores.primaria).toBe(CORES[2]);

    const auditoria = await naLoja(
      poolApp,
      A.id,
      async (c) =>
        (
          await c.query<{ ator_id: string; dados: unknown }>(
            "select ator_id, dados from auditoria_loja where acao = 'tema.versao_restaurada' and alvo = 'tema:v1'",
          )
        ).rows,
    );
    expect(auditoria).toEqual([
      {
        ator_id: A.dono,
        dados: {
          versao: 1,
          revisao: restaurado.revisao,
          logo_removido: false,
          banners_removidos: 0,
        },
      },
    ]);
    // Sem evento: nada mudou na vitrine.
    const eventos = await naLoja(
      poolApp,
      A.id,
      async (c) =>
        (await c.query("select 1 from outbox_eventos where tipo = 'tema.publicado'")).rowCount,
    );
    expect(eventos).toBe(3);

    const publicado = await pedir('POST', '/painel/tema/publicar', {
      revisao: restaurado.revisao,
    });
    expect(publicado.statusCode, publicado.body).toBe(200);
    expect(temaPainelRespostaSchema.parse(publicado.json()).versao).toBe(4);
    expect((await vitrine(A.subdominio)).tema.cores.primaria).toBe(CORES[0]);
    const lista = await listar();
    expect(lista.itens[0]).toMatchObject({ versao: 4, atual: true });
    expect(lista.total).toBe(4);
  });

  it('restaurar a versão atual descarta o rascunho em edição', async () => {
    const atual = await lerTema();
    const salvo = await pedir('PUT', '/painel/tema/rascunho', {
      tema: comCor('#6d214f'),
      revisao: atual.revisao,
    });
    expect(salvo.statusCode).toBe(200);
    const { revisao } = temaPainelRespostaSchema.parse(salvo.json());
    const resposta = await restaurar(4, revisao);
    expect(resposta.statusCode, resposta.body).toBe(200);
    expect(restaurarVersaoTemaRespostaSchema.parse(resposta.json()).rascunho).toEqual(
      comCor(CORES[0]),
    );
  });

  it('revisão divergente: 409; versão inexistente: 404; versão inválida: 400', async () => {
    const { revisao } = await lerTema();
    expect((await restaurar(1, revisao - 1)).statusCode).toBe(409);
    expect((await restaurar(1, revisao + 1)).statusCode).toBe(409);
    expect((await restaurar(999, revisao)).statusCode).toBe(404);
    expect((await restaurar(999, revisao - 1)).statusCode).toBe(404);
    expect((await pedir('GET', '/painel/tema/versoes/999')).statusCode).toBe(404);
    for (const invalida of ['abc', '0', '-1', '1.5', '99999999999']) {
      expect((await pedir('GET', `/painel/tema/versoes/${invalida}`)).statusCode, invalida).toBe(
        400,
      );
      expect((await restaurar(invalida, revisao)).statusCode, invalida).toBe(400);
    }
    expect(
      (await pedir('POST', '/painel/tema/versoes/1/restaurar', { revisao, tema: {} })).statusCode,
    ).toBe(400);
    expect((await lerTema()).revisao).toBe(revisao);
  });

  it('imagem excluída: marcada na lista e removida ao restaurar, com aviso', async () => {
    const logo = await imagemPronta(A.id);
    const banner1 = await imagemPronta(A.id);
    const banner2 = await imagemPronta(A.id);
    const banner = (imagemId: string) => ({
      imagemId,
      titulo: null,
      subtitulo: null,
      textoAlternativo: null,
      link: null,
    });
    const comImagens: Tema = {
      ...comCor('#0b6e4f'),
      logoImagemId: logo,
      banners: [banner(banner1), banner(banner2)],
    };
    const { versao } = await salvarEPublicar(comImagens);
    // Sai da versão publicada para que a restauração mude o rascunho.
    await salvarEPublicar(comCor('#1f2328'));

    await naLoja(poolApp, A.id, (c) =>
      c.query('update imagens_loja set excluido_em = now() where id = any($1)', [[logo, banner1]]),
    );
    const item = (await listar()).itens.find((v) => v.versao === versao);
    expect(item).toMatchObject({ imagensIndisponiveis: 2, valida: true, atual: false });

    const resposta = await restaurar(versao, (await lerTema()).revisao);
    expect(resposta.statusCode, resposta.body).toBe(200);
    const restaurado = restaurarVersaoTemaRespostaSchema.parse(resposta.json());
    expect(restaurado.imagensRemovidas).toEqual({ logo: true, banners: 1 });
    expect(restaurado.rascunho).toEqual({
      ...comImagens,
      logoImagemId: null,
      banners: [banner(banner2)],
    });
    // O rascunho restaurado pode ser publicado (só sobrou imagem disponível).
    const publicado = await pedir('POST', '/painel/tema/publicar', {
      revisao: restaurado.revisao,
    });
    expect(publicado.statusCode, publicado.body).toBe(200);
  });

  it('versão gravada fora do schema: valida false, 422 ao abrir e ao restaurar', async () => {
    await naLoja(poolApp, A.id, (c) =>
      c.query(`insert into temas_loja_versoes (tenant_id, versao, tema) values ($1, 1000, $2)`, [
        A.id,
        JSON.stringify({ esquema: 0, cor: 'azul' }),
      ]),
    );
    const item = (await listar()).itens.find((v) => v.versao === 1000);
    expect(item).toMatchObject({ valida: false, imagensIndisponiveis: 0, atual: false });
    expect((await pedir('GET', '/painel/tema/versoes/1000')).statusCode).toBe(422);
    const { revisao } = await lerTema();
    expect((await restaurar(1000, revisao)).statusCode).toBe(422);
    expect((await lerTema()).revisao).toBe(revisao);
  });
});

describe('histórico do tema: permissões e isolamento entre lojas', () => {
  it('somente leitura lista e abre, mas não restaura (403)', async () => {
    const comoLeitor = comoLojista(A.leitor, A.id);
    expect((await listar('', comoLeitor)).total).toBeGreaterThan(0);
    expect((await pedir('GET', '/painel/tema/versoes/1', undefined, comoLeitor)).statusCode).toBe(
      200,
    );
    const { revisao } = await lerTema();
    expect((await restaurar(1, revisao, comoLeitor)).statusCode).toBe(403);
  });

  it('a loja B não lista, não abre e não restaura versões da loja A', async () => {
    const comoB = comoDono(B);
    expect(await listar('', comoB)).toEqual({ itens: [], total: 0, pagina: 1, porPagina: 20 });
    expect((await pedir('GET', '/painel/tema/versoes/1', undefined, comoB)).statusCode).toBe(404);
    expect((await restaurar(1, 0, comoB)).statusCode).toBe(404);
    // O dono da B não troca de loja pelo cabeçalho.
    expect(
      (await pedir('GET', '/painel/tema/versoes', undefined, comoLojista(B.dono, A.id))).statusCode,
    ).toBe(403);
    // Nada foi criado na B.
    const linhas = await naLoja(
      poolApp,
      B.id,
      async (c) => (await c.query('select 1 from temas_loja')).rowCount,
    );
    expect(linhas).toBe(0);
  });
});
