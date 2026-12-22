import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { PapelLojista } from '@ecommerce/contratos';
import type { Queue } from 'bullmq';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import {
  type DadosJobEmailAviso,
  type DadosJobEvento,
  FILA_EMAILS,
  FILA_EVENTOS,
  TAREFA_ENVIAR_EMAIL_AVISO,
  type TipoAvisoLojista,
} from '../../src/infra/filas/filas.js';
import { TarefasEmails } from '../../src/modules/emails/tarefas-emails.js';
import { WorkerModule } from '../../src/worker.module.js';
import { naLoja } from '../apoio/banco.js';
import { CHAVE_RESEND_FALSA, type EmailRecebido, ResendFalso } from '../apoio/resend-falso.js';
import { mudarComoDono } from '../apoio/senha.js';

// Avisos ao dono e ao gerente (etapa 6, fatias 4a a 4c): o worker inteiro, com o Resend falso.
const COMPRADOR = {
  nome: 'Nome Sigiloso',
  email: 'comprador@sigiloso.exemplo',
  cpf: '52998224725',
  telefone: '11987654321',
};

let resend: ResendFalso;
let worker: INestApplicationContext;
let app: pg.Pool;
let plataforma: pg.Pool;
const registros: unknown[][] = [];

interface Pessoa {
  id: string;
  email: string;
}

interface Loja {
  id: string;
  dono: Pessoa;
  gerente: Pessoa;
}

async function criarPessoa(loja: string, papel: PapelLojista, comSenha = true): Promise<Pessoa> {
  const email = `${papel}-${randomUUID()}@equipe.exemplo`;
  const id = await naLoja(plataforma, loja, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      'insert into usuarios_lojista (nome, email) values ($1, $2) returning id',
      ['Pessoa da Loja', email],
    );
    await c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
      loja,
      rows[0]!.id,
      papel,
    ]);
    return rows[0]!.id;
  });
  if (comSenha) {
    await mudarComoDono(
      'credenciais_lojista',
      "insert into credenciais_lojista (usuario_id, hash_senha) values ($1, '$argon2id$teste')",
      [id],
    );
  }
  return { id, email };
}

/** Loja com um membro de cada papel e um dono que ainda não criou a senha. */
async function criarLoja(): Promise<Loja> {
  const { rows } = await plataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja & <Avisos>', $1, '11222333000181', 'ativa') returning id`,
    [`avisos-${randomUUID().slice(0, 8)}`],
  );
  const { id } = rows[0]!;
  const dono = await criarPessoa(id, 'dono');
  const gerente = await criarPessoa(id, 'gerente');
  await criarPessoa(id, 'operador');
  await criarPessoa(id, 'somente_leitura');
  await criarPessoa(id, 'dono', false);
  return { id, dono, gerente };
}

/** Pedido com pagamento; `haHoras`: a idade do fato. As colunas do pagamento seguem os CHECKs. */
async function criarPedido(
  loja: Loja,
  aviso: TipoAvisoLojista,
  haHoras = 0,
): Promise<{ id: string; pagamentoId: string; alvoId: string; numero: number }> {
  const numero = Math.floor(Math.random() * 1_000_000_000) + 1;
  const pago = aviso !== 'pagamento_divergente' && aviso !== 'estorno_falhou';
  return naLoja(app, loja.id, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into pedidos (tenant_id, numero, status, metodo_pagamento, subtotal_centavos,
         frete_centavos, total_centavos, cliente_email, cliente_nome, cliente_cpf, cliente_telefone,
         endereco_entrega, chave_idempotencia, hash_corpo, carrinho_resumo, expira_em, pago_em,
         encerrado_em)
       values ($1, $2, $3, 'cartao', 5000, 2000, 7000, $4, $5, $6, $7,
         '{"logradouro":"Rua Sigilosa"}', gen_random_uuid(), repeat('a', 64), repeat('b', 64), now(),
         case when $3 = 'pago' then now() - make_interval(hours => $8) end,
         case when $3 = 'expirado' then now() - make_interval(hours => $8) end)
       returning id`,
      [
        loja.id,
        numero,
        pago ? 'pago' : 'expirado',
        COMPRADOR.email,
        COMPRADOR.nome,
        COMPRADOR.cpf,
        COMPRADOR.telefone,
        haHoras,
      ],
    );
    const id = rows[0]!.id;
    const { rows: pagamento } = await c.query<{ id: string }>(
      `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, id_externo, metodo,
         valor_centavos, status, divergencia, divergente_em, valor_recebido_centavos,
         estornado_fora_em, contestacao, contestacao_em, contestacao_encerrada_em,
         estorno_estado, estorno_solicitado_em, estorno_erro_codigo, updated_at)
       select $1, $2, 'falso', gen_random_uuid(), $3, 'cartao', 7000,
         case when $4 = 'estornado_fora' then 'estornado' else 'aprovado' end,
         case when $4 in ('pagamento_divergente', 'estorno_falhou') then 'sem_saldo' end,
         case when $4 in ('pagamento_divergente', 'estorno_falhou') then f.em end,
         case when $4 in ('pagamento_divergente', 'estorno_falhou') then 7000 end,
         case when $4 = 'estornado_fora' then f.em end,
         case $4 when 'contestacao_aberta' then 'aberta' when 'contestacao_encerrada' then 'ganha' end,
         case when $4 like 'contestacao%' then f.em end,
         case when $4 = 'contestacao_encerrada' then f.em end,
         case when $4 = 'estorno_falhou' then 'falhou' end,
         case when $4 = 'estorno_falhou' then f.em end,
         case when $4 = 'estorno_falhou' then 'estorno_recusado' end,
         f.em
       from (select now() - make_interval(hours => $5) as em) f
       returning id`,
      [loja.id, id, `falso_${randomUUID()}`, aviso, haHoras],
    );
    const pagamentoId = pagamento[0]!.id;
    return { id, pagamentoId, alvoId: aviso === 'pedido_pago' ? id : pagamentoId, numero };
  });
}

/** Pedido pago com o envio no estado que gera o aviso. */
async function criarEnvio(
  loja: Loja,
  aviso: 'etiqueta_falhou' | 'nao_entregue',
  haHoras = 0,
): Promise<{ id: string; alvoId: string; numero: number }> {
  const { id, numero } = await criarPedido(loja, 'pedido_pago');
  const { rows } = await naLoja(app, loja.id, (c) =>
    c.query<{ id: string }>(
      `insert into envios (tenant_id, pedido_id, provedor, servico_id, nome, volumes,
         documento_tipo, estado, solicitado_em, updated_at)
       values ($1, $2, 'falso', '1', 'PAC', '[]', 'declaracao', $3, now(),
         now() - make_interval(hours => $4))
       returning id`,
      [loja.id, id, aviso === 'etiqueta_falhou' ? 'falhou' : 'nao_entregue', haHoras],
    ),
  );
  return { id, alvoId: rows[0]!.id, numero };
}

/** Melhor Envio que recusou renovar a autorização; devolve o id da integração. */
async function criarFreteRecusado(loja: Loja, haHoras = 0): Promise<string> {
  const { rows } = await naLoja(app, loja.id, (c) =>
    c.query<{ id: string }>(
      `insert into integracoes_loja (tenant_id, categoria, provedor, ambiente, status_conexao,
         erro_codigo, testada_em)
       values ($1, 'frete', 'melhor_envio', 'sandbox', 'falhou', 'reautorizar',
         now() - make_interval(hours => $2))
       returning id`,
      [loja.id, haHoras],
    ),
  );
  return rows[0]!.id;
}

const suspender = (loja: Loja) =>
  plataforma.query(
    `update tenants set status = 'suspensa', suspensa_em = now(),
       motivo_suspensao = 'suspeita_fraude' where id = $1`,
    [loja.id],
  );

/** O aviso da suspensão e o da reativação leem a data no próprio evento. */
async function criarEventoDaLoja(
  loja: Loja,
  tipo: 'loja.suspensa' | 'loja.reativada',
  haHoras = 0,
): Promise<string> {
  const { rows } = await naLoja(plataforma, loja.id, (c) =>
    c.query<{ id: string }>(
      `insert into outbox_eventos (tenant_id, tipo, agregado_id, dados, chave_idempotencia, criado_em)
       values ($1, $2, $1, '{}', $3, now() - make_interval(hours => $4)) returning id`,
      [loja.id, tipo, randomUUID(), haHoras],
    ),
  );
  return rows[0]!.id;
}

const criarAlvo = (loja: Loja, aviso: TipoAvisoLojista, haHoras = 0) =>
  aviso === 'etiqueta_falhou' || aviso === 'nao_entregue'
    ? criarEnvio(loja, aviso, haHoras)
    : criarPedido(loja, aviso, haHoras);

const mudar = (loja: Loja, sql: string, id: string) =>
  naLoja(app, loja.id, (c) => c.query(sql, [id]));

const filas = () => [FILA_EVENTOS, FILA_EMAILS].map((f) => worker.get<Queue>(f, { strict: false }));

/** Entrega o evento duas vezes, como numa repetição do publicador, e espera as filas. */
async function publicar(
  loja: Loja,
  evento: Pick<DadosJobEvento, 'tipo' | 'agregadoId'> & Partial<Pick<DadosJobEvento, 'dados'>>,
  eventoId: string = randomUUID(),
): Promise<string> {
  for (let i = 0; i < 2; i++) {
    await filas()[0]!.add(evento.tipo, { tenantId: loja.id, eventoId, dados: {}, ...evento });
  }
  await esperarFilas();
  return eventoId;
}

/** O evento só termina depois de enfileirar os e-mails: contar as duas filas em ordem basta. */
async function esperarFilas(): Promise<void> {
  const limite = Date.now() + 15_000;
  for (const fila of filas()) {
    while ((await fila.getJobCountByTypes('active', 'waiting', 'prioritized')) > 0) {
      if (Date.now() > limite) throw new Error('as filas não terminaram a tempo');
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

const enviar = (
  loja: string,
  aviso: TipoAvisoLojista,
  alvoId: string,
  usuarioId: string,
  { eventoId = randomUUID(), attemptsMade = 0 }: { eventoId?: string; attemptsMade?: number } = {},
) => {
  const data: DadosJobEmailAviso = { tenantId: loja, eventoId, usuarioId, aviso, alvoId };
  return worker.get(TarefasEmails, { strict: false }).executar({
    name: TAREFA_ENVIAR_EMAIL_AVISO,
    id: 'teste',
    data,
    attemptsMade,
    opts: { attempts: 12 },
  });
};

/** Os avisos, sem os e-mails que o mesmo evento manda ao comprador. */
const avisos = () => resend.emails.filter((e) => !e.to.includes(COMPRADOR.email));
const destinos = (lista: EmailRecebido[]) => lista.map((e) => e.to.join()).sort();
const donoEGerente = (loja: Loja) => [loja.dono.email, loja.gerente.email].sort();

beforeAll(async () => {
  resend = await ResendFalso.iniciar();
  app = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 2 });
  plataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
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
  const guardar = (...partes: unknown[]) => void registros.push(partes);
  modulo.useLogger({ log: guardar, warn: guardar, error: guardar, fatal: guardar });
  worker = await modulo.init();
});

afterAll(async () => {
  await worker?.close();
  await app?.end();
  await plataforma?.end();
  await resend?.fechar();
});

beforeEach(() => {
  resend.limpar();
  registros.length = 0;
});

describe('avisos ao lojista: do evento ao envio', () => {
  it('pedido pago: dono e gerente recebem cada um o seu, uma vez, sem dados do comprador', async () => {
    const loja = await criarLoja();
    const pedido = await criarPedido(loja, 'pedido_pago');
    const eventoId = await publicar(loja, { tipo: 'pedido.pago', agregadoId: pedido.id });

    // Operador, somente leitura e o dono sem senha ficam de fora.
    expect(destinos(avisos())).toEqual(donoEGerente(loja));
    const link = `http://painel.teste/pedidos/detalhe?id=${pedido.id}&loja=${loja.id}`;
    for (const { id, email } of [loja.dono, loja.gerente]) {
      const aviso = avisos().find((e) => e.to.includes(email))!;
      expect(aviso).toMatchObject({
        chave: `${eventoId}_${id}`,
        from: '"Plataforma" <conta@plataforma.test>',
        to: [email],
        subject: `Pedido pago: nº ${pedido.numero} na Loja & Avisos`,
        tags: [],
      });
      expect(aviso.reply_to).toBeUndefined();
      expect(aviso.text).toContain(link);
      expect(aviso.html).toContain('Loja &amp; &lt;Avisos&gt;');
      for (const dado of [...Object.values(COMPRADOR), 'Sigilosa', '@equipe.exemplo']) {
        expect(`${aviso.subject}${aviso.html}${aviso.text}`).not.toContain(dado);
      }
    }

    // Nenhum endereço ou dado do comprador nas filas nem no log.
    const jobs = (await Promise.all(filas().map((f) => f.getJobs()))).flat();
    expect(jobs.length).toBeGreaterThan(2);
    expect(registros.length).toBeGreaterThan(0);
    const vistos = JSON.stringify([
      jobs.map((j) => [j.id, j.data as unknown, j.returnvalue as unknown, j.failedReason]),
      registros,
    ]);
    for (const dado of [...Object.values(COMPRADOR), 'Sigilosa', '@equipe.exemplo']) {
      expect(vistos).not.toContain(dado);
    }
  });

  it.each([
    ['pagamento.divergente', 'pagamento_divergente', 'Pagamento a devolver', {}],
    ['pagamento.contestado', 'contestacao_aberta', 'Pagamento contestado', {}],
    ['pagamento.contestacao_encerrada', 'contestacao_encerrada', 'Contestação ganha', {}],
    [
      'pagamento.estornado',
      'estornado_fora',
      'Pagamento estornado no provedor',
      { origem: 'provedor' },
    ],
    ['pagamento.estorno_falhou', 'estorno_falhou', 'Devolução não concluída', {}],
    ['envio.falhou', 'etiqueta_falhou', 'Etiqueta com falha', {}],
    ['envio.nao_entregue', 'nao_entregue', 'Pedido não entregue', {}],
  ] as const)('%s: um aviso por pessoa', async (tipo, aviso, titulo, dados) => {
    const loja = await criarLoja();
    const pedido = await criarAlvo(loja, aviso);
    await publicar(loja, { tipo, agregadoId: pedido.alvoId, dados });
    expect(destinos(avisos())).toEqual(donoEGerente(loja));
    for (const { subject, text } of avisos()) {
      expect(subject).toContain(`${titulo}: nº ${pedido.numero}`);
      expect(text).toContain(`id=${pedido.id}&loja=${loja.id}`);
    }
  });

  it('integracao.reautorizar: um aviso por pessoa, sem pedido, com o link das integrações', async () => {
    const loja = await criarLoja();
    const agregadoId = await criarFreteRecusado(loja);
    await publicar(loja, { tipo: 'integracao.reautorizar', agregadoId });
    expect(destinos(avisos())).toEqual(donoEGerente(loja));
    for (const { subject, text } of avisos()) {
      expect(subject).toBe('Melhor Envio desconectado na Loja & Avisos');
      expect(text).toContain(`http://painel.teste/integracoes?loja=${loja.id}`);
    }
  });

  it.each([
    ['loja.suspensa', 'suspensa', 'Loja suspensa na Loja & Avisos'],
    ['loja.reativada', 'ativa', 'Loja reativada na Loja & Avisos'],
  ] as const)('%s: só o dono recebe, uma vez e sem o motivo', async (tipo, status, assunto) => {
    const loja = await criarLoja();
    if (status === 'suspensa') await suspender(loja);
    const eventoId = await criarEventoDaLoja(loja, tipo);
    await publicar(loja, { tipo, agregadoId: loja.id }, eventoId);
    expect(destinos(resend.emails)).toEqual([loja.dono.email]);
    const [aviso] = resend.emails;
    expect(aviso).toMatchObject({ subject: assunto, chave: `${eventoId}_${loja.dono.id}` });
    expect(`${aviso!.html}${aviso!.text}`).not.toMatch(/fraude|motivo/i);
    expect(aviso!.text.includes(`http://painel.teste/pedidos?loja=${loja.id}`)).toBe(
      status === 'ativa',
    );
  });

  it('quem desligou o pedido pago não o recebe, mas recebe os de problema', async () => {
    const [loja, outra] = [await criarLoja(), await criarLoja()];
    await mudar(
      loja,
      'update membros_loja set avisar_pedido_pago = false where usuario_id = $1',
      loja.dono.id,
    );
    const pedido = await criarPedido(loja, 'pedido_pago');
    await publicar(loja, { tipo: 'pedido.pago', agregadoId: pedido.id });
    expect(destinos(avisos())).toEqual([loja.gerente.email]);

    resend.limpar();
    const { alvoId } = await criarPedido(loja, 'contestacao_aberta');
    await publicar(loja, { tipo: 'pagamento.contestado', agregadoId: alvoId });
    expect(destinos(avisos())).toEqual(donoEGerente(loja));

    resend.limpar();
    const daOutra = await criarPedido(outra, 'pedido_pago');
    await publicar(outra, { tipo: 'pedido.pago', agregadoId: daOutra.id });
    expect(destinos(avisos())).toEqual(donoEGerente(outra));
  });

  it('estorno pedido pelo painel não gera aviso', async () => {
    const loja = await criarLoja();
    const pedido = await criarPedido(loja, 'estornado_fora');
    await publicar(loja, {
      tipo: 'pagamento.estornado',
      agregadoId: pedido.pagamentoId,
      dados: { origem: 'painel' },
    });
    expect(resend.chamadas).toHaveLength(0);
  });
});

describe('avisos ao lojista: quando não sai', () => {
  it.each([
    [
      'pedido_pago',
      "update pedidos set status = 'cancelado', pago_em = null, encerrado_em = now() where id = $1",
    ],
    [
      'pagamento_divergente',
      `update pagamentos set status = 'estornado', estorno_estado = 'concluido',
         estorno_solicitado_em = now() where id = $1`,
    ],
    [
      'contestacao_aberta',
      `update pagamentos set status = 'estornado', contestacao = 'perdida',
         contestacao_encerrada_em = now() where id = $1`,
    ],
    // O dono tentou de novo.
    [
      'estorno_falhou',
      `update pagamentos set estorno_estado = 'solicitado', estorno_solicitado_em = now(),
         estorno_erro_codigo = null where id = $1`,
    ],
    // O painel não deixa devolver com a contestação aberta.
    [
      'estorno_falhou',
      "update pagamentos set contestacao = 'aberta', contestacao_em = now() where id = $1",
    ],
    ['etiqueta_falhou', "update envios set estado = 'solicitado' where id = $1"],
    ['nao_entregue', "update envios set estado = 'entregue' where id = $1"],
  ] as const)('%s: a condição deixou de valer', async (aviso, sql) => {
    const loja = await criarLoja();
    const { alvoId: alvo } = await criarAlvo(loja, aviso);
    await expect(enviar(loja.id, aviso, alvo, loja.dono.id)).resolves.toBe('enviado');
    await mudar(loja, sql, alvo);
    await expect(enviar(loja.id, aviso, alvo, loja.dono.id)).resolves.toBe('ignorado');
    expect(resend.emails).toHaveLength(1);
  });

  it.each([
    ['pedido_pago', "status = 'estornado', estornado_fora_em = now()"],
    ['pedido_pago', "contestacao = 'aberta', contestacao_em = now()"],
    ['contestacao_encerrada', "status = 'estornado', estornado_fora_em = now()"],
  ] as const)('%s: o pedido continua pago, mas o pagamento mudou (%s)', async (aviso, mudanca) => {
    const loja = await criarLoja();
    const pedido = await criarPedido(loja, aviso);
    await mudar(loja, `update pagamentos set ${mudanca} where id = $1`, pedido.pagamentoId);
    const alvo = aviso === 'pedido_pago' ? pedido.id : pedido.pagamentoId;
    await expect(enviar(loja.id, aviso, alvo, loja.dono.id)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
  });

  it('contestação ainda aberta não gera o aviso de encerrada; perdida muda o texto', async () => {
    const loja = await criarLoja();
    const { pagamentoId } = await criarPedido(loja, 'contestacao_aberta');
    const encerrada = () => enviar(loja.id, 'contestacao_encerrada', pagamentoId, loja.dono.id);
    await expect(encerrada()).resolves.toBe('ignorado');
    await mudar(
      loja,
      `update pagamentos set status = 'estornado', contestacao = 'perdida',
         contestacao_encerrada_em = now() where id = $1`,
      pagamentoId,
    );
    await expect(encerrada()).resolves.toBe('enviado');
    expect(resend.emails[0]!.subject).toContain('Contestação perdida');
    // Perdida não é estorno feito no provedor.
    await expect(enviar(loja.id, 'estornado_fora', pagamentoId, loja.dono.id)).resolves.toBe(
      'ignorado',
    );
  });

  it.each([
    'pedido_pago',
    'pagamento_divergente',
    'contestacao_aberta',
    'contestacao_encerrada',
    'estornado_fora',
    'estorno_falhou',
    'etiqueta_falhou',
    'nao_entregue',
  ] as const)('%s: fato com mais de 12 h', async (aviso) => {
    const loja = await criarLoja();
    const { alvoId } = await criarAlvo(loja, aviso, 13);
    await expect(enviar(loja.id, aviso, alvoId, loja.dono.id)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
  });

  it('frete desconectado: já reconectado, com mais de 12 h ou de outra loja', async () => {
    const [a, b, antiga] = [await criarLoja(), await criarLoja(), await criarLoja()];
    const integracao = await criarFreteRecusado(a);
    const avisar = (loja: Loja, alvo: string) =>
      enviar(loja.id, 'frete_desconectado', alvo, loja.dono.id);
    await expect(avisar(b, integracao)).resolves.toBe('ignorado');
    await expect(avisar(antiga, await criarFreteRecusado(antiga, 13))).resolves.toBe('ignorado');
    await mudar(
      a,
      "update integracoes_loja set status_conexao = 'ok', erro_codigo = null where id = $1",
      integracao,
    );
    await expect(avisar(a, integracao)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
  });

  it('suspensão e reativação: a loja mudou de estado, passou de 12 h, gerente ou evento alheio', async () => {
    const [a, b] = [await criarLoja(), await criarLoja()];
    const suspensao = await criarEventoDaLoja(a, 'loja.suspensa');
    const avisar = (
      loja: Loja,
      aviso: 'loja_suspensa' | 'loja_reativada',
      eventoId: string,
      pessoa = loja.dono,
    ) => enviar(loja.id, aviso, loja.id, pessoa.id, { eventoId });
    // Já reativada quando o aviso da suspensão chega.
    await expect(avisar(a, 'loja_suspensa', suspensao)).resolves.toBe('ignorado');
    await suspender(a);
    await suspender(b);
    const reativacao = await criarEventoDaLoja(a, 'loja.reativada');
    await expect(avisar(a, 'loja_reativada', reativacao)).resolves.toBe('ignorado');
    const antiga = await criarEventoDaLoja(a, 'loja.suspensa', 13);
    await expect(avisar(a, 'loja_suspensa', antiga)).resolves.toBe('ignorado');
    await expect(avisar(a, 'loja_suspensa', suspensao, a.gerente)).resolves.toBe('ignorado');
    await expect(avisar(b, 'loja_suspensa', suspensao)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
    await expect(avisar(a, 'loja_suspensa', suspensao)).resolves.toBe('enviado');
  });

  it('envio de outra loja não gera aviso', async () => {
    const [a, b] = [await criarLoja(), await criarLoja()];
    const { alvoId } = await criarEnvio(a, 'nao_entregue');
    await expect(enviar(b.id, 'nao_entregue', alvoId, b.dono.id)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
  });

  it('pedido ou pessoa de outra loja, papel rebaixado e quem saiu da loja', async () => {
    const [a, b] = [await criarLoja(), await criarLoja()];
    const pedido = await criarPedido(a, 'pedido_pago');
    const avisar = (loja: Loja, pessoa: Pessoa) =>
      enviar(loja.id, 'pedido_pago', pedido.id, pessoa.id);
    await expect(avisar(b, b.dono)).resolves.toBe('ignorado');
    await expect(avisar(a, b.dono)).resolves.toBe('ignorado');
    await mudar(
      a,
      "update membros_loja set papel = 'operador' where usuario_id = $1",
      a.gerente.id,
    );
    await expect(avisar(a, a.gerente)).resolves.toBe('ignorado');
    await mudar(a, 'delete from membros_loja where usuario_id = $1', a.gerente.id);
    await expect(avisar(a, a.gerente)).resolves.toBe('ignorado');
    expect(resend.chamadas).toHaveLength(0);
    await expect(avisar(a, a.dono)).resolves.toBe('enviado');
  });
});

describe('avisos ao lojista: falhas', () => {
  it('a falha no envio a um não repete o do outro, e o erro não leva o endereço', async () => {
    const loja = await criarLoja();
    const { id } = await criarPedido(loja, 'pedido_pago');
    const eventoId = randomUUID();
    const avisar = (pessoa: Pessoa, attemptsMade = 0) =>
      enviar(loja.id, 'pedido_pago', id, pessoa.id, { eventoId, attemptsMade });
    await expect(avisar(loja.dono)).resolves.toBe('enviado');
    resend.falharCom(503);
    const erro = await avisar(loja.gerente, 11).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(erro!.name).toBe('ErroProvedorEmail');
    expect(JSON.stringify(registros)).toContain('provedor_indisponivel');
    expect(JSON.stringify([erro!.message, registros])).not.toContain('@equipe.exemplo');
    resend.normalizar();
    await expect(avisar(loja.gerente)).resolves.toBe('enviado');
    // Repetir o que já saiu manda a mesma chave: o Resend não envia de novo.
    await expect(avisar(loja.dono)).resolves.toBe('enviado');
    expect(destinos(resend.emails)).toEqual(donoEGerente(loja));
  });
});
