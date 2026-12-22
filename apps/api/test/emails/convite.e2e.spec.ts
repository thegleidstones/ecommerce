import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { lojaCadastradaRespostaSchema } from '@ecommerce/contratos';
import type { Queue } from 'bullmq';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { type Configuracao, carregarConfiguracao } from '../../src/config/configuracao.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import {
  FILA_EMAILS,
  FILA_EVENTOS,
  TAREFA_ENVIAR_EMAIL_CONVITE,
} from '../../src/infra/filas/filas.js';
import { EmailsConviteService } from '../../src/modules/emails/emails-convite.service.js';
import { TarefasEmails } from '../../src/modules/emails/tarefas-emails.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoEquipe, criarApp, ORIGEM_PAINEL } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { CHAVE_RESEND_FALSA, ResendFalso } from '../apoio/resend-falso.js';

// Convite do dono por e-mail (etapa 6, fatia 3a; decisões 0003 e 0010): API, worker e Resend falso.
const ADMIN = SEMENTE.equipe.administrador.id;
const LINK = /http:\/\/painel\.teste\/definir-senha#convite=([A-Za-z0-9_-]{43})/;

let app: NestFastifyApplication;
let resend: ResendFalso;
let worker: INestApplicationContext;
let pool: pg.Pool;
const registros: unknown[][] = [];

const configuracaoDoWorker = (extra: Record<string, string> = {}): Configuracao =>
  carregarConfiguracao({
    ...process.env,
    LOG_LEVEL: 'silent',
    EMAILS_LIGADOS: 'sim',
    EMAIL_PROVEDOR: 'resend',
    EMAIL_REMETENTE: 'conta@plataforma.test',
    EMAIL_NOME_PLATAFORMA: 'Plataforma <X>',
    RESEND_CHAVE_API: CHAVE_RESEND_FALSA,
    RESEND_URL: resend.url,
    RESEND_TIMEOUT_MS: '2000',
    ...extra,
  });

async function iniciarWorker(configuracao: Configuracao): Promise<INestApplicationContext> {
  const modulo = await Test.createTestingModule({
    imports: [WorkerModule.registrar(configuracao)],
  }).compile();
  // Guarda tudo o que iria para o log, para conferir que nada sigiloso aparece.
  const guardar = (...partes: unknown[]) => void registros.push(partes);
  modulo.useLogger({ log: guardar, warn: guardar, error: guardar, fatal: guardar });
  return modulo.init();
}

async function cadastrarLoja() {
  const email = `dona-${randomUUID()}@convite.exemplo`;
  const resposta = await app.inject({
    method: 'POST',
    url: '/master/lojas',
    headers: comoEquipe(ADMIN),
    payload: {
      nome: 'Loja da Dona',
      subdominio: `convite-${randomUUID().slice(0, 8)}`,
      documento: '52998224725',
      dono: { nome: 'Dona Sigilosa', email },
    },
  });
  expect(resposta.statusCode).toBe(201);
  return {
    id: lojaCadastradaRespostaSchema.parse(resposta.json()).id,
    email,
    corpo: resposta.body,
  };
}

const eventosDaLoja = (loja: string) =>
  naLoja(
    pool,
    loja,
    async (c) =>
      (
        await c.query<{ id: string; tipo: string; agregado_id: string; dados: object }>(
          "select id, tipo, agregado_id, dados from outbox_eventos where tipo = 'convite.criado' order by criado_em",
        )
      ).rows,
  );

const publicar = (loja: string, evento: Awaited<ReturnType<typeof eventosDaLoja>>[number]) =>
  worker.get<Queue>(FILA_EVENTOS, { strict: false }).add(evento.tipo, {
    tenantId: loja,
    eventoId: evento.id,
    tipo: evento.tipo,
    agregadoId: evento.agregado_id,
    dados: evento.dados,
  });

const executar = (loja: string, conviteId: string, attemptsMade = 0, onde = worker) =>
  onde.get(TarefasEmails, { strict: false }).executar({
    name: TAREFA_ENVIAR_EMAIL_CONVITE,
    id: 'teste',
    data: { tenantId: loja, conviteId },
    attemptsMade,
    opts: { attempts: 12 },
  });

const post = (url: string, payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST',
    url,
    payload,
    remoteAddress: `10.9.${randomInt(256)}.${randomInt(1, 255)}`,
    headers: { origin: ORIGEM_PAINEL },
  });

async function ate(condicao: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  const limite = Date.now() + ms;
  while (!(await condicao())) {
    if (Date.now() > limite) throw new Error('condição não atingida a tempo');
    await new Promise((r) => setTimeout(r, 50));
  }
}

beforeAll(async () => {
  resend = await ResendFalso.iniciar();
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
  app = await criarApp();
  worker = await iniciarWorker(configuracaoDoWorker());
});

afterAll(async () => {
  await worker?.close();
  await app?.close();
  await pool?.end();
  await resend?.fechar();
});

beforeEach(() => {
  resend.limpar();
  registros.length = 0;
});

describe('convite do dono por e-mail', () => {
  it('do cadastro no Master ao link, à senha e ao login, com o evento repetido', async () => {
    const loja = await cadastrarLoja();
    const [evento, ...outros] = await eventosDaLoja(loja.id);
    expect(outros).toEqual([]);
    expect(evento!.dados).toEqual({ conviteId: evento!.agregado_id });
    await publicar(loja.id, evento!);
    await publicar(loja.id, evento!);
    const filas = [FILA_EVENTOS, FILA_EMAILS].map((f) => worker.get<Queue>(f, { strict: false }));
    await ate(
      async () =>
        resend.emails.length > 0 &&
        (await Promise.all(filas.map((f) => f.getJobCountByTypes('active', 'waiting')))).every(
          (n) => n === 0,
        ),
    );

    expect(resend.emails).toHaveLength(1);
    const [recebido] = resend.emails;
    expect(recebido).toMatchObject({
      chave: evento!.agregado_id,
      from: '"Plataforma X" <conta@plataforma.test>',
      to: [loja.email],
      tags: [],
    });
    expect(recebido!.reply_to).toBeUndefined();
    expect(recebido!.text).not.toContain('Dona Sigilosa');
    const token = LINK.exec(recebido!.text)![1]!;
    expect(recebido!.html).toContain(`#convite=${token}"`);

    // Nem o token nem o endereço fora do e-mail: resposta do Master, outbox, filas e log.
    const jobs = (await Promise.all(filas.map((f) => f.getJobs()))).flat();
    expect(jobs.length).toBeGreaterThan(1);
    const vistos = JSON.stringify([
      loja.corpo,
      await eventosDaLoja(loja.id),
      jobs.map((j) => [j.id, j.data as unknown, j.returnvalue as unknown, j.failedReason]),
      registros,
    ]);
    expect(registros.length).toBeGreaterThan(0);
    expect(vistos).not.toContain(token);
    expect(vistos).not.toContain('@convite.exemplo');

    const senha = 'casaco-de-la-verde';
    const definir = () => post('/painel/auth/definir-senha', { convite: token, senha });
    expect((await definir()).statusCode).toBe(204);
    expect((await definir()).statusCode).toBe(400);
    expect((await post('/painel/auth/entrar', { email: loja.email, senha })).statusCode).toBe(200);
    // Convite usado: uma repetição tardia da fila não manda outro e-mail.
    await expect(executar(loja.id, evento!.agregado_id)).resolves.toBe('ignorado');
  });

  it('convite revogado antes do envio não sai; o novo, sim', async () => {
    const loja = await cadastrarLoja();
    const novo = await app.inject({
      method: 'POST',
      url: `/master/lojas/${loja.id}/convite`,
      headers: comoEquipe(ADMIN),
    });
    expect(novo.statusCode).toBe(201);
    const [antigo, atual] = await eventosDaLoja(loja.id);
    await expect(executar(loja.id, antigo!.agregado_id)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
    await expect(executar(loja.id, atual!.agregado_id)).resolves.toBe('enviado');
    expect(resend.emails).toHaveLength(1);
  });

  it('o convite de uma loja não sai pelo job de outra', async () => {
    const [a, b] = [await cadastrarLoja(), await cadastrarLoja()];
    const [daA] = await eventosDaLoja(a.id);
    await expect(executar(b.id, daA!.agregado_id)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
  });

  it('com a CHAVE_SEGREDOS trocada, nada sai (o link não valeria)', async () => {
    const loja = await cadastrarLoja();
    const [evento] = await eventosDaLoja(loja.id);
    const outro = await iniciarWorker(
      configuracaoDoWorker({
        EMAILS_LIGADOS: 'nao',
        CHAVE_SEGREDOS: `v2:${Buffer.alloc(32, 'z').toString('base64')}`,
      }),
    );
    try {
      await expect(executar(loja.id, evento!.agregado_id, 0, outro)).resolves.toBe('ignorado');
    } finally {
      await outro.close();
    }
    expect(resend.chamadas).toHaveLength(0);
  });

  it('5xx sobe para a fila sem o endereço nem o link; 422 desiste na hora', async () => {
    const loja = await cadastrarLoja();
    const [evento] = await eventosDaLoja(loja.id);
    resend.falharCom(503);
    const erro = await executar(loja.id, evento!.agregado_id, 11).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(erro!.name).toBe('ErroProvedorEmail');
    expect(JSON.stringify([erro!.message, registros])).not.toMatch(/@convite\.exemplo|#convite=/);
    // Tentativas esgotadas: só o log diz.
    expect(JSON.stringify(registros)).toContain('provedor_indisponivel');
    resend.falharCom(422, 'validation_error');
    await expect(executar(loja.id, evento!.agregado_id)).resolves.toBe('falhou');
    resend.normalizar();
    await expect(executar(loja.id, evento!.agregado_id)).resolves.toBe('enviado');
  });

  it('a API não tem o serviço que lê o endereço do dono', () => {
    expect(() => app.get(EmailsConviteService, { strict: false })).toThrow();
  });
});
