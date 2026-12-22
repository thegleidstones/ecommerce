import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { lojaCadastradaRespostaSchema } from '@ecommerce/contratos';
import type { Queue } from 'bullmq';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { tokenDoConvite } from '../../src/infra/auth/token-link.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import {
  FILA_EMAILS,
  FILA_EVENTOS,
  TAREFA_ENVIAR_EMAIL_REDEFINICAO,
  TAREFA_ENVIAR_EMAIL_SENHA_ALTERADA,
} from '../../src/infra/filas/filas.js';
import { EmailsSenhaService } from '../../src/modules/emails/emails-senha.service.js';
import { TarefasEmails } from '../../src/modules/emails/tarefas-emails.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoEquipe, criarApp, ORIGEM_PAINEL } from '../apoio/app.js';
import { CHAVE_RESEND_FALSA, ResendFalso } from '../apoio/resend-falso.js';
import { eventosDeSenha, mudarComoDono } from '../apoio/senha.js';

// Redefinir a senha por e-mail e aviso de troca (etapa 6, fatia 3b): API, worker e Resend falso.
const LINK = /http:\/\/painel\.teste\/redefinir-senha#token=([A-Za-z0-9_-]{43})/;
const SENHA = 'casaco-de-la-verde';
const SENHA_NOVA = 'saia-de-linho-bege';

let app: NestFastifyApplication;
let resend: ResendFalso;
let worker: INestApplicationContext;
let pool: pg.Pool;
const registros: unknown[][] = [];

const post = (url: string, payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST',
    url,
    payload,
    remoteAddress: `10.8.${randomInt(256)}.${randomInt(1, 255)}`,
    headers: { origin: ORIGEM_PAINEL },
  });

/** Loja nova com o dono já com senha. */
async function lojaComDono() {
  const email = `dona-${randomUUID()}@senha.exemplo`;
  const resposta = await app.inject({
    method: 'POST',
    url: '/master/lojas',
    headers: comoEquipe(SEMENTE.equipe.administrador.id),
    payload: {
      nome: 'Loja da Dona',
      subdominio: `senha-${randomUUID().slice(0, 8)}`,
      documento: '52998224725',
      dono: { nome: 'Dona Sigilosa', email },
    },
  });
  expect(resposta.statusCode).toBe(201);
  const { id } = lojaCadastradaRespostaSchema.parse(resposta.json());
  const [convite] = await eventosDeSenha(pool, id, 'convite.criado');
  const token = tokenDoConvite(process.env.CHAVE_SEGREDOS!, convite!.agregado_id);
  const definir = await post('/painel/auth/definir-senha', { convite: token, senha: SENHA });
  expect(definir.statusCode).toBe(204);
  return { id, email };
}

async function pedirLink(loja: { id: string; email: string }): Promise<string> {
  const { statusCode } = await post('/painel/auth/esqueci-senha', { email: loja.email });
  expect(statusCode).toBe(204);
  const eventos = await eventosDeSenha(pool, loja.id, 'senha.redefinicao_solicitada');
  return eventos.at(-1)!.agregado_id;
}

const executar = (name: string, data: Record<string, string>, attemptsMade = 0) =>
  worker
    .get(TarefasEmails, { strict: false })
    .executar({ name, id: 'teste', data, attemptsMade, opts: { attempts: 12 } });

const enviarLink = (loja: string, redefinicaoId: string, attemptsMade = 0) =>
  executar(TAREFA_ENVIAR_EMAIL_REDEFINICAO, { tenantId: loja, redefinicaoId }, attemptsMade);

const filas = () => [FILA_EVENTOS, FILA_EMAILS].map((f) => worker.get<Queue>(f, { strict: false }));

/** Entrega o evento duas vezes, como o publicador faria numa repetição, e espera as filas. */
async function publicarDuasVezes(loja: string, tipo: string, esperados: number) {
  const evento = (await eventosDeSenha(pool, loja, tipo)).at(-1)!;
  for (let i = 0; i < 2; i++) {
    await filas()[0]!.add(tipo, {
      tenantId: loja,
      eventoId: evento.id,
      tipo,
      agregadoId: evento.agregado_id,
      dados: evento.dados,
    });
  }
  const limite = Date.now() + 15_000;
  const paradas = async () =>
    (
      await Promise.all(filas().map((f) => f.getJobCountByTypes('active', 'waiting', 'delayed')))
    ).every((n) => n === 0);
  while (resend.emails.length < esperados || !(await paradas())) {
    if (Date.now() > limite) throw new Error('as filas não terminaram a tempo');
    await new Promise((r) => setTimeout(r, 50));
  }
  return evento;
}

beforeAll(async () => {
  resend = await ResendFalso.iniciar();
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
  app = await criarApp();
  const modulo = await Test.createTestingModule({
    imports: [
      WorkerModule.registrar(
        carregarConfiguracao({
          ...process.env,
          LOG_LEVEL: 'silent',
          EMAILS_LIGADOS: 'sim',
          EMAIL_PROVEDOR: 'resend',
          EMAIL_REMETENTE: 'conta@plataforma.test',
          EMAIL_NOME_PLATAFORMA: 'Plataforma',
          RESEND_CHAVE_API: CHAVE_RESEND_FALSA,
          RESEND_URL: resend.url,
          RESEND_TIMEOUT_MS: '2000',
        }),
      ),
    ],
  }).compile();
  // Guarda tudo o que iria para o log, para conferir que nada sigiloso aparece.
  const guardar = (...partes: unknown[]) => void registros.push(partes);
  modulo.useLogger({ log: guardar, warn: guardar, error: guardar, fatal: guardar });
  worker = await modulo.init();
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

describe('e-mails de senha do lojista', () => {
  it('do pedido ao link, à senha nova, ao login e ao aviso, com os eventos repetidos', async () => {
    const loja = await lojaComDono();
    const redefinicao = await pedirLink(loja);
    const pedido = await publicarDuasVezes(loja.id, 'senha.redefinicao_solicitada', 1);
    expect(pedido.dados).toEqual({ redefinicaoId: redefinicao });

    expect(resend.emails).toHaveLength(1);
    const [email] = resend.emails;
    expect(email).toMatchObject({
      chave: redefinicao,
      from: '"Plataforma" <conta@plataforma.test>',
      to: [loja.email],
      tags: [],
    });
    expect(email!.reply_to).toBeUndefined();
    const token = LINK.exec(email!.text)![1]!;
    expect(email!.html).toContain(`#token=${token}"`);

    const redefinir = await post('/painel/auth/redefinir-senha', { token, senha: SENHA_NOVA });
    expect(redefinir.statusCode).toBe(204);
    const entrar = (senha: string) => post('/painel/auth/entrar', { email: loja.email, senha });
    expect((await entrar(SENHA)).statusCode).toBe(401);
    expect((await entrar(SENHA_NOVA)).statusCode).toBe(200);

    const troca = await publicarDuasVezes(loja.id, 'senha.alterada', 2);
    expect(resend.emails).toHaveLength(2);
    const aviso = resend.emails[1]!;
    expect(aviso).toMatchObject({ chave: troca.id, to: [loja.email] });
    expect(aviso.text).toContain('foi alterada em');
    expect(aviso.html).not.toContain('<a ');
    for (const { text } of resend.emails) expect(text).not.toContain('Dona Sigilosa');

    // Nem o token nem o endereço fora do e-mail: outbox, filas e log.
    const jobs = (await Promise.all(filas().map((f) => f.getJobs()))).flat();
    expect(jobs.length).toBeGreaterThan(2);
    expect(registros.length).toBeGreaterThan(0);
    const vistos = JSON.stringify([
      pedido,
      troca,
      jobs.map((j) => [j.id, j.data as unknown, j.returnvalue as unknown, j.failedReason]),
      registros,
    ]);
    expect(vistos).not.toContain(token);
    expect(vistos).not.toContain('@senha.exemplo');

    // Link usado: uma repetição tardia da fila não manda outro e-mail.
    await expect(enviarLink(loja.id, redefinicao)).resolves.toBe('ignorado');
  });

  it('link vencido ou pedido pelo job de outra loja não sai', async () => {
    const [a, b] = [await lojaComDono(), await lojaComDono()];
    const redefinicao = await pedirLink(a);
    await expect(enviarLink(b.id, redefinicao)).resolves.toBe('ignorado');
    await mudarComoDono(
      'redefinicoes_senha',
      "update redefinicoes_senha set expira_em = now() - interval '1 second' where id = $1",
      [redefinicao],
    );
    await expect(enviarLink(a.id, redefinicao)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
  });

  it('o aviso só sai até 12 h depois da troca e pela loja do usuário', async () => {
    const [a, b] = [await lojaComDono(), await lojaComDono()];
    await pedirLink(a);
    const [evento] = await eventosDeSenha(pool, a.id, 'senha.redefinicao_solicitada');
    await enviarLink(a.id, evento!.agregado_id);
    const token = LINK.exec(resend.emails[0]!.text)![1]!;
    expect(
      (await post('/painel/auth/redefinir-senha', { token, senha: SENHA_NOVA })).statusCode,
    ).toBe(204);
    resend.limpar();

    const [troca] = await eventosDeSenha(pool, a.id, 'senha.alterada');
    const avisar = (loja: string) =>
      executar(TAREFA_ENVIAR_EMAIL_SENHA_ALTERADA, {
        tenantId: loja,
        usuarioId: troca!.agregado_id,
        eventoId: troca!.id,
      });
    await expect(avisar(b.id)).resolves.toBe('ignorado');
    await expect(avisar(a.id)).resolves.toBe('enviado');
    await mudarComoDono(
      'credenciais_lojista',
      "update credenciais_lojista set updated_at = now() - interval '13 hours' where usuario_id = $1",
      [troca!.agregado_id],
    );
    await expect(avisar(a.id)).resolves.toBe('ignorado');
    expect(resend.emails).toHaveLength(1);
  });

  it('5xx sobe para a fila sem o endereço nem o link; 422 desiste na hora', async () => {
    const loja = await lojaComDono();
    const redefinicao = await pedirLink(loja);
    resend.falharCom(503);
    const erro = await enviarLink(loja.id, redefinicao, 11).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(erro!.name).toBe('ErroProvedorEmail');
    expect(JSON.stringify([erro!.message, registros])).not.toMatch(/@senha\.exemplo|#token=/);
    // Tentativas esgotadas: só o log diz.
    expect(JSON.stringify(registros)).toContain('provedor_indisponivel');
    resend.falharCom(422, 'validation_error');
    await expect(enviarLink(loja.id, redefinicao)).resolves.toBe('falhou');
    resend.normalizar();
    await expect(enviarLink(loja.id, redefinicao)).resolves.toBe('enviado');
  });

  it('a API não tem o serviço que lê o endereço do lojista', () => {
    expect(() => app.get(EmailsSenhaService, { strict: false })).toThrow();
  });
});
