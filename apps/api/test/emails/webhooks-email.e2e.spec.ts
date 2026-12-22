import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  carregarConfiguracao,
  CONFIGURACAO,
  type Configuracao,
} from '../../src/config/configuracao.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { montarAviso, type MudancasAviso, SEGREDO_WEBHOOK_FALSO } from '../apoio/resend-falso.js';
import { ipAleatorio } from '../apoio/vitrine.js';

// Webhook do Resend (etapa 6, fatia 2c; decisão 0010). As linhas de e-mail nascem direto no banco: o
// envio é de emails.e2e.spec.
const ROTA = '/webhooks/email/resend';
const A: string = SEMENTE.lojas.aurora.id;
const B: string = SEMENTE.lojas.brisa.id;
const DESTINATARIO = 'comprador-sigiloso@exemplo.com';

let app: NestFastifyApplication;
let pool: pg.Pool;

interface Email {
  loja: string;
  /** Id em `emails_pedido`. */
  id: string;
  idExterno: string;
}

/** E-mail já enviado; `gravado: false`: a linha não sabe o id do provedor. */
async function novoEmail({ loja = A, gravado = true, estado = 'enviado' } = {}): Promise<Email> {
  const idExterno = randomUUID();
  return naLoja(pool, loja, async (c) => {
    const { rows: pedido } = await c.query<{ id: string }>(
      `insert into pedidos (tenant_id, numero, metodo_pagamento, subtotal_centavos, frete_centavos,
         total_centavos, cliente_email, cliente_nome, cliente_cpf, cliente_telefone,
         endereco_entrega, chave_idempotencia, hash_corpo, carrinho_resumo, expira_em)
       values ($1, $2, 'pix', 100, 0, 100, $3, 'Ana', '52998224725', '11987654321', '{}',
         gen_random_uuid(), repeat('a', 64), repeat('b', 64), now()) returning id`,
      [loja, Math.floor(Math.random() * 1_000_000_000) + 1, DESTINATARIO],
    );
    const { rows } = await c.query<{ id: string }>(
      `insert into emails_pedido (tenant_id, pedido_id, tipo, estado, id_externo, enviado_em)
       values ($1, $2, 'pedido_pago', $3, $4, case when $3 = 'enviado' then now() end)
       returning id`,
      [loja, pedido[0]!.id, estado, gravado ? idExterno : null],
    );
    return { loja, id: rows[0]!.id, idExterno };
  });
}

const aviso = (email: Email, tipo: string, mudancas?: MudancasAviso) =>
  montarAviso(
    {
      id: email.idExterno,
      from: 'pedidos@plataforma.test',
      to: [DESTINATARIO],
      subject: 'Pagamento confirmado',
      tags: [
        { name: 'loja', value: email.loja },
        { name: 'email', value: email.id },
      ],
    },
    tipo,
    mudancas,
  );

const enviar = (
  { corpo, cabecalhos }: ReturnType<typeof montarAviso>,
  ip = ipAleatorio(),
  em = app,
) =>
  em.inject({
    method: 'POST',
    url: ROTA,
    remoteAddress: ip,
    headers: { 'content-type': 'application/json', ...cabecalhos },
    payload: corpo,
  });

/** Aviso assinado; confere o 200. */
async function avisar(email: Email, tipo: string, mudancas?: MudancasAviso) {
  const resposta = await enviar(aviso(email, tipo, mudancas));
  expect(resposta.statusCode, resposta.body).toBe(200);
  expect(resposta.json()).toEqual({ recebido: true });
  expect(resposta.headers['cache-control']).toBe('no-store');
}

async function linha({ loja, id }: Email) {
  const [lida] = await naLoja(
    pool,
    loja,
    async (c) =>
      (
        await c.query<{ estado: string; entrega: string | null; entrega_em: Date | null }>(
          'select estado, entrega, entrega_em from emails_pedido where id = $1',
          [id],
        )
      ).rows,
  );
  return lida!;
}
const entrega = async (email: Email) => (await linha(email)).entrega;

const recebidos = ({ loja, id }: Email) =>
  naLoja(
    pool,
    loja,
    async (c) =>
      (
        await c.query<{ evento_externo_id: string; corpo: unknown }>(
          `select evento_externo_id, corpo from webhooks_recebidos
           where provedor = 'resend' and corpo->>'emailId' = $1`,
          [id],
        )
      ).rows,
  );

const configurar = (segredo: string): Configuracao =>
  carregarConfiguracao({
    ...process.env,
    LOG_LEVEL: 'silent',
    RESEND_SEGREDO_WEBHOOK: segredo,
  });

beforeAll(async () => {
  const config = configurar(SEGREDO_WEBHOOK_FALSO);
  app = await criarApp({ ajustar: (c) => c.overrideProvider(CONFIGURACAO).useValue(config) });
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 3 });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const devolucao = (type: string, subType?: string): MudancasAviso => ({
  data: { bounce: { type, subType, message: `Falhou para ${DESTINATARIO}` } },
});

describe('webhook do Resend: avisos', () => {
  it.each<[string, string, MudancasAviso | undefined, string]>([
    ['devolução definitiva', 'email.bounced', devolucao('Permanent', 'General'), 'devolvido'],
    ['devolução sem subtipo', 'email.bounced', devolucao('Permanent'), 'devolvido'],
    ['devolução indeterminada', 'email.bounced', devolucao('Undetermined'), 'devolvido'],
    ['devolução suprimida', 'email.bounced', devolucao('Permanent', 'Suppressed'), 'bloqueado'],
    [
      'devolução pela lista da conta',
      'email.bounced',
      devolucao('Permanent', 'OnAccountSuppressionList'),
      'bloqueado',
    ],
    ['reclamação', 'email.complained', undefined, 'reclamado'],
    ['supressão', 'email.suppressed', undefined, 'bloqueado'],
  ])('%s', async (_caso, tipo, mudancas, esperado) => {
    const email = await novoEmail();
    await avisar(email, tipo, mudancas);
    const lida = await linha(email);
    expect(lida).toMatchObject({ estado: 'enviado', entrega: esperado });
    expect(lida.entrega_em).toBeInstanceOf(Date);
    const gravados = await recebidos(email);
    expect(gravados.map((g) => g.corpo)).toEqual([{ tipo, emailId: email.id }]);
    // Nada do destinatário no que foi gravado.
    expect(JSON.stringify([lida, gravados])).not.toContain('@');
  });

  it.each<[string, string, MudancasAviso | undefined]>([
    ['devolução passageira', 'email.bounced', devolucao('Transient', 'MailboxFull')],
    ['devolução temporária', 'email.bounced', devolucao('Temporary')],
    ['devolução sem o tipo', 'email.bounced', { data: { bounce: null } }],
    ['evento sem interesse', 'email.delivered', undefined],
    ['sem etiquetas', 'email.complained', { data: { tags: {} } }],
    ['etiquetas em outro formato', 'email.complained', { data: { tags: [{ name: 'loja' }] } }],
    ['etiqueta que não é id', 'email.complained', { data: { tags: { loja: 'x', email: 'y' } } }],
    ['email_id fora do formato', 'email.complained', { data: { email_id: 'a b' } }],
  ])('%s: 200 sem gravar', async (_caso, tipo, mudancas) => {
    const email = await novoEmail();
    await avisar(email, tipo, mudancas);
    expect(await linha(email)).toMatchObject({ entrega: null, entrega_em: null });
    expect(await recebidos(email)).toEqual([]);
  });

  it('aviso repetido (mesmo svix-id) grava uma vez, mesmo simultâneo', async () => {
    const email = await novoEmail();
    const id = `msg_${randomUUID()}`;
    await Promise.all([1, 2, 3].map(() => avisar(email, 'email.bounced', { id })));
    const { entrega_em: primeira } = await linha(email);
    await avisar(email, 'email.bounced', { id });
    expect(await recebidos(email)).toHaveLength(1);
    expect((await linha(email)).entrega_em).toEqual(primeira);
  });

  it('a reclamação troca a devolução, e nada troca a reclamação', async () => {
    const email = await novoEmail();
    await avisar(email, 'email.bounced');
    expect(await entrega(email)).toBe('devolvido');
    await avisar(email, 'email.complained');
    await avisar(email, 'email.bounced');
    await avisar(email, 'email.suppressed');
    expect(await entrega(email)).toBe('reclamado');
    expect(await recebidos(email)).toHaveLength(4);
  });

  it('vale sem o id do provedor na linha (resposta perdida) e com ela ainda pendente', async () => {
    const semId = await novoEmail({ gravado: false });
    await avisar(semId, 'email.bounced');
    expect(await entrega(semId)).toBe('devolvido');
    const pendente = await novoEmail({ gravado: false, estado: 'pendente' });
    await avisar(pendente, 'email.bounced');
    expect(await linha(pendente)).toMatchObject({ estado: 'pendente', entrega: 'devolvido' });
  });

  it('email_id de outra mensagem: 200 sem gravar', async () => {
    const email = await novoEmail();
    await avisar({ ...email, idExterno: randomUUID() }, 'email.bounced');
    expect(await entrega(email)).toBeNull();
    expect(await recebidos(email)).toEqual([]);
  });

  it('etiqueta de outra loja, ou de loja que não existe: nada muda em nenhuma', async () => {
    const daBrisa = await novoEmail({ loja: B });
    for (const loja of [A, randomUUID()]) {
      await avisar({ ...daBrisa, loja }, 'email.complained');
    }
    expect(await entrega(daBrisa)).toBeNull();
    expect(await recebidos(daBrisa)).toEqual([]);
    expect(await recebidos({ ...daBrisa, loja: A })).toEqual([]);
  });
});

describe('webhook do Resend: assinatura', () => {
  it('inválida não grava nada; as falhas chegam ao 429 e a válida do mesmo IP continua passando', async () => {
    const email = await novoEmail();
    const ip = ipAleatorio();
    const certo = aviso(email, 'email.bounced');
    const agora = Math.floor(Date.now() / 1000);
    const outro = `whsec_${Buffer.alloc(24, 'x').toString('base64')}`;
    const errados = [
      { ...certo, cabecalhos: {} },
      { ...certo, corpo: certo.corpo.replace('email.bounced', 'email.complained') },
      aviso(email, 'email.bounced', { segredo: outro }),
      aviso(email, 'email.bounced', { timestamp: agora - 400 }),
      aviso(email, 'email.bounced', { timestamp: agora + 400 }),
    ];
    for (const errado of errados) expect((await enviar(errado, ip)).statusCode).toBe(401);
    for (let i = errados.length; i < 30; i++) {
      expect((await enviar(errados[0]!, ip)).statusCode).toBe(401);
    }
    expect((await enviar(errados[0]!, ip)).statusCode).toBe(429);
    expect(await entrega(email)).toBeNull();
    expect(await recebidos(email)).toEqual([]);
    expect((await enviar(certo, ip)).statusCode).toBe(200);
    expect(await entrega(email)).toBe('devolvido');
  });

  it('sem o segredo configurado, 404 mesmo com assinatura válida', async () => {
    const config = configurar('');
    const semSegredo = await criarApp({
      ajustar: (c) => c.overrideProvider(CONFIGURACAO).useValue(config),
    });
    try {
      const email = await novoEmail();
      const resposta = await enviar(aviso(email, 'email.bounced'), ipAleatorio(), semSegredo);
      expect(resposta.statusCode).toBe(404);
      expect(await entrega(email)).toBeNull();
    } finally {
      await semSegredo.close();
    }
  });
});
