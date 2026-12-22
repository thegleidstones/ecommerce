import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import {
  type DadosJobEvento,
  FILA_EMAILS,
  FILA_EVENTOS,
  TAREFA_ENVIAR_EMAIL_PEDIDO,
  type TipoEmailPedido,
  tipoEmailPedidoSchema,
} from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import {
  EmailsPedidoService,
  TETO_RECEBIDOS_POR_DESTINATARIO,
} from '../../src/modules/emails/emails-pedido.service.js';
import { TarefasEmails } from '../../src/modules/emails/tarefas-emails.js';
import { WorkerModule } from '../../src/worker.module.js';
import { naLoja } from '../apoio/banco.js';
import { CHAVE_RESEND_FALSA, ResendFalso } from '../apoio/resend-falso.js';

// E-mails do pedido (etapa 6, fatia 1; decisão 0010): o worker inteiro, com o Resend falso.
const A: string = SEMENTE.lojas.aurora.id;
const B: string = SEMENTE.lojas.brisa.id;
const REMETENTE = 'pedidos@plataforma.test';
const PIX = 'PIX-DE-TESTE-NAO-PAGAR-e2e';
const NOME = 'Nome Sigiloso';
const CPF = '52998224725';
const TELEFONE = '11987654321';

let resend: ResendFalso;
let worker: INestApplicationContext;
let pool: pg.Pool;
let emails: EmailsPedidoService;
let contexto: ContextoRequisicao;

const novoEmail = () => `c-${randomUUID()}@exemplo.com`;

interface OpcoesPedido {
  loja?: string;
  email?: string;
  /** `cancelado` nasce pago e com a devolução pedida; ver `canceladoSemPagar`. */
  status?: 'aguardando_pagamento' | 'pago' | 'expirado' | 'cancelado';
  canceladoSemPagar?: boolean;
  canceladoHaHoras?: number;
  /** Minutos até o fim da reserva (negativo: já venceu). */
  expiraMin?: number;
  pagoHaHoras?: number;
  expiradoHaHoras?: number;
  metodo?: 'pix' | 'cartao';
  cobranca?: boolean;
}

/** Pedido com um item e a cobrança Pix, direto no banco. */
async function criarPedido(opcoes: OpcoesPedido = {}): Promise<{ id: string; email: string }> {
  const { loja = A, email = novoEmail(), status = 'aguardando_pagamento' } = opcoes;
  return naLoja(pool, loja, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into pedidos (tenant_id, numero, status, metodo_pagamento, subtotal_centavos,
         frete_centavos, total_centavos, cliente_email, cliente_nome, cliente_cpf, cliente_telefone,
         endereco_entrega, chave_idempotencia, hash_corpo, carrinho_resumo, expira_em, pago_em,
         encerrado_em)
       values ($1, $2, $3, $11, 5000, 2000, 7000, $4, $5, $6, $7, '{"logradouro":"Rua Sigilosa"}',
         gen_random_uuid(), repeat('a', 64), repeat('b', 64), now() + make_interval(mins => $8),
         case when $3 = 'pago' or ($3 = 'cancelado' and not $12)
           then now() - make_interval(hours => $9) end,
         case when $3 in ('expirado', 'cancelado') then now() - make_interval(hours => $10) end)
       returning id`,
      [
        loja,
        Math.floor(Math.random() * 1_000_000_000) + 1,
        status,
        email,
        NOME,
        CPF,
        TELEFONE,
        opcoes.expiraMin ?? 30,
        opcoes.pagoHaHoras ?? 0,
        opcoes.expiradoHaHoras ?? opcoes.canceladoHaHoras ?? 0,
        opcoes.metodo ?? 'pix',
        opcoes.canceladoSemPagar ?? false,
      ],
    );
    const id = rows[0]!.id;
    await c.query(
      `insert into pedido_itens (tenant_id, pedido_id, variacao_id, produto_nome,
         variacao_descricao, preco_unitario_centavos, quantidade, total_centavos)
       select $1, $2, id, 'Vestido <midi>', 'Azul / M', 5000, 1, 5000 from variacoes order by created_at, id limit 1`,
      [loja, id],
    );
    if (opcoes.cobranca !== false) {
      await c.query(
        `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, id_externo,
           metodo, valor_centavos, status, pix_copia_cola, expira_em)
         values ($1, $2, 'falso', gen_random_uuid(), $3, 'pix', 7000, $4, $5,
           now() + make_interval(mins => $6))`,
        [
          loja,
          id,
          `falso_${randomUUID()}`,
          status === 'pago' ? 'aprovado' : 'pendente',
          PIX,
          opcoes.expiraMin ?? 30,
        ],
      );
    }
    return { id, email };
  });
}

/** Pedido pago e cancelado pela loja, com a devolução pedida (como a rota de cancelar grava). */
async function cancelado(opcoes: OpcoesPedido = {}) {
  const pedido = await criarPedido({ ...opcoes, status: 'cancelado', cobranca: false });
  await executarSql(
    `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, id_externo, metodo,
       valor_centavos, status, divergencia, divergente_em, valor_recebido_centavos, estorno_estado,
       estorno_solicitado_em)
     values ($1, $2, 'falso', gen_random_uuid(), $3, $4, 7000, 'aprovado', 'pedido_cancelado', now(),
       7000, 'solicitado', now())`,
    [A, pedido.id, `falso_${randomUUID()}`, opcoes.metodo ?? 'pix'],
  );
  return pedido;
}

interface OpcoesEnvio {
  estado?: string;
  haHoras?: number;
  /** Estado de cada etiqueta; as postadas têm código de rastreio. */
  etiquetas?: string[];
}

/** Envio do pedido direto no banco, com a data da postagem ou da entrega. */
async function criarEnvio(pedidoId: string, opcoes: OpcoesEnvio = {}, loja = A): Promise<string> {
  const { estado = 'postado', haHoras = 0, etiquetas = ['postada'] } = opcoes;
  return naLoja(pool, loja, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into envios (tenant_id, pedido_id, provedor, servico_id, nome, transportadora, volumes,
         documento_tipo, estado, solicitado_em, postado_em, entregue_em)
       values ($1, $2, 'melhor_envio', '1', 'PAC', 'Correios <X>', '[]', 'declaracao', $3, now(),
         case when $3 = 'postado' then now() - make_interval(hours => $4) end,
         case when $3 = 'entregue' then now() - make_interval(hours => $4) end)
       returning id`,
      [loja, pedidoId, estado, haHoras],
    );
    for (const [volume, etiqueta] of etiquetas.entries()) {
      await c.query(
        `insert into envio_etiquetas (tenant_id, envio_id, volume, id_externo, estado, rastreio)
         values ($1, $2, $3, gen_random_uuid()::text, $4, $5)`,
        [loja, rows[0]!.id, volume, etiqueta, etiqueta === 'gerada' ? null : `AA${volume}BR`],
      );
    }
    return rows[0]!.id;
  });
}

const executarSql = (sql: string, valores: unknown[]) =>
  naLoja(pool, A, (c) => c.query(sql, valores));

/** Pedido expirado que recebeu o "recebido". */
async function expiradoComRecebido(opcoes: OpcoesPedido = {}) {
  const pedido = await criarPedido({ ...opcoes, status: 'expirado' });
  await executarSql(
    `insert into emails_pedido (tenant_id, pedido_id, tipo, estado, enviado_em)
     values ($1, $2, 'pedido_recebido', 'enviado', now())`,
    [A, pedido.id],
  );
  return pedido;
}

const definirContato = (loja: string, email: string | null) =>
  naLoja(pool, loja, (c) =>
    c.query(
      `insert into contato_loja (tenant_id, email) values ($1, $2)
       on conflict (tenant_id) do update set email = excluded.email`,
      [loja, email],
    ),
  );

const enviar = (pedidoId: string, tipo: TipoEmailPedido = 'pedido_recebido', loja = A) =>
  executarJobDaLoja(contexto, { tenantId: loja }, null, () => emails.enviar(pedidoId, tipo));

const linhas = (pedidoId: string, loja = A) =>
  naLoja(
    pool,
    loja,
    async (c) =>
      (
        await c.query<{
          id: string;
          tipo: string;
          estado: string;
          provedor: string | null;
          id_externo: string | null;
          erro_codigo: string | null;
        }>(
          `select id, tipo, estado, provedor, id_externo, erro_codigo from emails_pedido
           where pedido_id = $1 order by tipo`,
          [pedidoId],
        )
      ).rows,
  );

const para = (email: string) => resend.emails.filter((e) => e.to.includes(email));

async function ate(condicao: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const limite = Date.now() + ms;
  while (!(await condicao())) {
    if (Date.now() > limite) throw new Error('condição não atingida a tempo');
    await new Promise((r) => setTimeout(r, 50));
  }
}

beforeAll(async () => {
  resend = await ResendFalso.iniciar();
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 4 });
  const configuracao = carregarConfiguracao({
    ...process.env,
    LOG_LEVEL: 'silent',
    EMAILS_LIGADOS: 'sim',
    EMAIL_PROVEDOR: 'resend',
    EMAIL_REMETENTE: REMETENTE,
    EMAIL_NOME_PLATAFORMA: 'Plataforma',
    RESEND_CHAVE_API: CHAVE_RESEND_FALSA,
    RESEND_URL: resend.url,
    RESEND_TIMEOUT_MS: '2000',
  });
  const modulo = await Test.createTestingModule({
    imports: [WorkerModule.registrar(configuracao)],
  }).compile();
  modulo.useLogger(false);
  worker = await modulo.init();
  emails = worker.get(EmailsPedidoService, { strict: false });
  contexto = worker.get(ContextoRequisicao, { strict: false });
});

afterAll(async () => {
  await worker?.close();
  await pool?.end();
  await resend?.fechar();
});

beforeEach(() => resend.limpar());

describe('e-mails do pedido: do evento ao envio', () => {
  const publicar = (evento: Pick<DadosJobEvento, 'tipo' | 'agregadoId' | 'dados'>) => {
    const dados: DadosJobEvento = { tenantId: A, eventoId: randomUUID(), ...evento };
    return worker
      .get<Queue>(FILA_EVENTOS, { strict: false })
      .add(dados.tipo, dados, { jobId: dados.eventoId });
  };

  it('pagamento.criado e pedido.pago geram um e-mail cada, mesmo com o evento repetido', async () => {
    const recebido = await criarPedido();
    const pago = await criarPedido({ status: 'pago' });
    for (let i = 0; i < 2; i++) {
      await publicar({
        tipo: 'pagamento.criado',
        agregadoId: randomUUID(),
        dados: { pedidoId: recebido.id },
      });
      await publicar({ tipo: 'pedido.pago', agregadoId: pago.id, dados: {} });
    }
    const enviados = async () =>
      [...(await linhas(recebido.id)), ...(await linhas(pago.id))].map((l) => l.estado);
    await ate(async () => (await enviados()).join() === 'enviado,enviado');
    const filaEventos = worker.get<Queue>(FILA_EVENTOS, { strict: false });
    const filaEmails = worker.get<Queue>(FILA_EMAILS, { strict: false });
    await ate(
      async () =>
        (await filaEventos.getJobCountByTypes('active', 'waiting')) +
          (await filaEmails.getJobCountByTypes('active', 'waiting')) ===
        0,
    );

    const [r, ...outrosR] = para(recebido.email);
    const [p, ...outrosP] = para(pago.email);
    expect([outrosR, outrosP]).toEqual([[], []]);
    expect(r!.from).toBe(`"${SEMENTE.lojas.aurora.nome}" <${REMETENTE}>`);
    expect(r!.subject).toContain('Recebemos o pedido');
    expect(r!.text).toContain(PIX);
    expect(r!.html).toContain('Vestido &lt;midi&gt;');
    expect(p!.subject).toContain('Pagamento confirmado');
    // O id da linha é a chave de idempotência, e o do provedor fica gravado.
    const [linha] = await linhas(recebido.id);
    expect(linha).toMatchObject({ id: r!.chave, provedor: 'resend', id_externo: r!.id });
    // As etiquetas voltam no webhook: só a loja e o id da linha.
    expect(r!.tags).toEqual([
      { name: 'loja', value: A },
      { name: 'email', value: linha!.id },
    ]);

    // Nada do comprador no corpo, e nunca o endereço dele no Redis.
    for (const e of [r!, p!]) {
      const corpo = `${e.subject}${e.html}${e.text}`;
      for (const dado of [NOME, CPF, TELEFONE, 'Sigilosa', recebido.email, pago.email]) {
        expect(corpo).not.toContain(dado);
      }
    }
    const jobs = await filaEmails.getJobs();
    expect(jobs.length).toBeGreaterThan(0);
    expect(JSON.stringify(jobs.map((j) => j.data as unknown))).not.toContain('@');
  });

  it('pedido.expirado, envio.postado e envio.entregue: um e-mail cada, mesmo com o evento repetido', async () => {
    const expirado = await expiradoComRecebido();
    const postado = await criarPedido({ status: 'pago' });
    const entregue = await criarPedido({ status: 'pago' });
    const envioPostado = await criarEnvio(postado.id);
    const envioEntregue = await criarEnvio(entregue.id, {
      estado: 'entregue',
      etiquetas: ['entregue'],
    });
    const jobs = [];
    for (let i = 0; i < 2; i++) {
      jobs.push(
        await publicar({ tipo: 'pedido.expirado', agregadoId: expirado.id, dados: {} }),
        await publicar({
          tipo: 'envio.postado',
          agregadoId: envioPostado,
          dados: { envioId: envioPostado, pedidoId: postado.id },
        }),
        await publicar({
          tipo: 'envio.entregue',
          agregadoId: envioEntregue,
          dados: { envioId: envioEntregue, pedidoId: entregue.id },
        }),
      );
    }
    const estadoDe = async (id: string, tipo: TipoEmailPedido) =>
      (await linhas(id)).find((l) => l.tipo === tipo)?.estado;
    await ate(
      async () =>
        (await estadoDe(expirado.id, 'pedido_expirado')) === 'enviado' &&
        (await estadoDe(postado.id, 'pedido_enviado')) === 'enviado' &&
        (await estadoDe(entregue.id, 'pedido_entregue')) === 'enviado',
    );
    for (const job of jobs) await ate(async () => (await job.getState()) === 'completed');
    const filaEmails = worker.get<Queue>(FILA_EMAILS, { strict: false });
    await ate(async () => (await filaEmails.getJobCountByTypes('active', 'waiting')) === 0);

    const recebidos = [expirado, postado, entregue].map((p) => para(p.email));
    expect(recebidos.map((e) => e.length)).toEqual([1, 1, 1]);
    const [x, e, f] = recebidos.map((lista) => lista[0]!);
    expect(x!.subject).toContain('O prazo de pagamento acabou');
    expect(x!.text).not.toContain(PIX);
    expect(e!.subject).toContain('Pedido enviado');
    expect(e!.html).toContain('Correios &lt;X&gt;');
    expect(e!.text).toContain('https://www.melhorrastreio.com.br/rastreio/AA0BR');
    expect(f!.subject).toContain('Pedido entregue');
    for (const { subject, html, text } of [x!, e!, f!]) {
      for (const dado of [NOME, CPF, TELEFONE, 'Sigilosa', '@exemplo.com']) {
        expect(`${subject}${html}${text}`).not.toContain(dado);
      }
    }
  });

  it('pedido.cancelado: um e-mail por pedido pago; nenhum para o que nunca foi pago', async () => {
    const pago = await cancelado();
    const semPagar = await criarPedido({ status: 'cancelado', canceladoSemPagar: true });
    const jobs = [];
    for (let i = 0; i < 2; i++) {
      for (const { id } of [pago, semPagar]) {
        jobs.push(await publicar({ tipo: 'pedido.cancelado', agregadoId: id, dados: {} }));
      }
    }
    for (const job of jobs) await ate(async () => (await job.getState()) === 'completed');
    await ate(async () => (await linhas(pago.id))[0]?.estado === 'enviado');
    await ate(async () => (await linhas(semPagar.id))[0]?.estado === 'ignorado');
    const filaEmails = worker.get<Queue>(FILA_EMAILS, { strict: false });
    await ate(async () => (await filaEmails.getJobCountByTypes('active', 'waiting')) === 0);

    expect(para(semPagar.email)).toHaveLength(0);
    expect(await linhas(semPagar.id)).toMatchObject([{ erro_codigo: 'pedido_nao_pago' }]);
    const [email, ...outros] = para(pago.email);
    expect(outros).toEqual([]);
    expect(email!.subject).toContain('Pedido cancelado');
    expect(email!.text).toContain('foi pedida ao provedor');
    for (const dado of [NOME, CPF, TELEFONE, 'Sigilosa', pago.email, PIX]) {
      expect(`${email!.subject}${email!.html}${email!.text}`).not.toContain(dado);
    }
  });

  it.each(['pagamento.criado', 'envio.postado', 'envio.entregue'])(
    '%s malformado não enfileira nada nem trava a fila',
    async (tipo) => {
      const job = await publicar({ tipo, agregadoId: randomUUID(), dados: {} });
      await ate(async () => (await job.getState()) === 'completed');
      expect(resend.chamadas).toHaveLength(0);
    },
  );
});

describe('e-mails do pedido: não repetir', () => {
  it('dois processos ao mesmo tempo: um e-mail só', async () => {
    const pedido = await criarPedido();
    resend.atrasar(200);
    await Promise.allSettled([enviar(pedido.id), enviar(pedido.id)]);
    resend.normalizar();
    await expect(enviar(pedido.id)).resolves.toBe('ja_concluido');
    expect(para(pedido.email)).toHaveLength(1);
    expect(await linhas(pedido.id)).toMatchObject([{ estado: 'enviado' }]);
  });

  it('resposta perdida depois do envio: repete com a mesma chave e não duplica', async () => {
    const pedido = await criarPedido();
    resend.perderResposta();
    await expect(enviar(pedido.id)).rejects.toMatchObject({ repetivel: true });
    expect(await linhas(pedido.id)).toMatchObject([
      { estado: 'pendente', erro_codigo: 'provedor_indisponivel' },
    ]);
    resend.normalizar();
    await expect(enviar(pedido.id)).resolves.toBe('enviado');
    expect(new Set(resend.chamadas.map((c) => c.chave)).size).toBe(1);
    expect(resend.chamadas).toHaveLength(2);
    expect(para(pedido.email)).toHaveLength(1);
    expect(await linhas(pedido.id)).toMatchObject([{ estado: 'enviado', erro_codigo: null }]);
  });
});

describe('e-mails do pedido: cancelado (etapa 5, fatia 9b)', () => {
  it('a devolução concluída entre duas tentativas não muda o corpo', async () => {
    const pedido = await cancelado({ metodo: 'cartao' });
    resend.perderResposta();
    await expect(enviar(pedido.id, 'pedido_cancelado')).rejects.toMatchObject({ repetivel: true });
    await executarSql(
      "update pagamentos set status = 'estornado', estorno_estado = 'concluido' where pedido_id = $1",
      [pedido.id],
    );
    resend.normalizar();
    await expect(enviar(pedido.id, 'pedido_cancelado')).resolves.toBe('enviado');
    // Com outro corpo, o Resend responde 409 e o id externo fica nulo.
    expect((await linhas(pedido.id))[0]!.id_externo).not.toBeNull();
    const [email, ...outros] = para(pedido.email);
    expect(outros).toEqual([]);
    expect(email!.text).toContain('até 10 dias úteis');
  });

  it('dinheiro que já tinha voltado: não diz que a devolução foi pedida', async () => {
    const pedido = await criarPedido({ status: 'cancelado', cobranca: false });
    await expect(enviar(pedido.id, 'pedido_cancelado')).resolves.toBe('enviado');
    const [email] = para(pedido.email);
    expect(email!.text).toContain('já tinha sido devolvido');
    expect(email!.text).not.toContain('foi pedida');
  });
});

describe('e-mails do pedido: aviso do provedor (fatia 2c)', () => {
  it('aviso gravado antes de a linha virar "enviado" não se perde nem trava o envio', async () => {
    const pedido = await criarPedido();
    resend.perderResposta();
    await expect(enviar(pedido.id)).rejects.toMatchObject({ repetivel: true });
    await executarSql(
      "update emails_pedido set entrega = 'devolvido', entrega_em = now() where pedido_id = $1",
      [pedido.id],
    );
    resend.normalizar();
    await expect(enviar(pedido.id)).resolves.toBe('enviado');
    const { rows } = await executarSql(
      'select estado, entrega, entrega_em is not null as com_data from emails_pedido where pedido_id = $1',
      [pedido.id],
    );
    expect(rows).toEqual([{ estado: 'enviado', entrega: 'devolvido', com_data: true }]);
  });
});

describe('e-mails do pedido: contato da loja', () => {
  const CONTATO_A = 'contato@aurora.exemplo';
  const CONTATO_B = 'contato@brisa.exemplo';
  afterEach(() => definirContato(A, null));

  it('com contato, todos os tipos saem com reply_to; o da outra loja nunca aparece', async () => {
    await definirContato(A, CONTATO_A);
    await definirContato(B, CONTATO_B);
    const recebido = await criarPedido();
    const pago = await criarPedido({ status: 'pago' });
    const expirado = await expiradoComRecebido();
    const postado = await criarPedido({ status: 'pago' });
    await criarEnvio(postado.id);
    const entregue = await criarPedido({ status: 'pago' });
    await criarEnvio(entregue.id, { estado: 'entregue', etiquetas: ['entregue'] });
    await enviar(recebido.id, 'pedido_recebido');
    await enviar(pago.id, 'pedido_pago');
    await enviar(expirado.id, 'pedido_expirado');
    await enviar(postado.id, 'pedido_enviado');
    await enviar(entregue.id, 'pedido_entregue');
    await enviar((await cancelado()).id, 'pedido_cancelado');
    expect(resend.emails).toHaveLength(tipoEmailPedidoSchema.options.length);
    for (const e of resend.emails) {
      expect(e.reply_to, e.subject).toEqual([CONTATO_A]);
      expect(e.text).toContain(`escreva para ${CONTATO_A}.`);
      expect(JSON.stringify(e)).not.toContain(CONTATO_B);
    }
  });

  it('sem contato (nem com o da outra loja definido), não há reply_to', async () => {
    await definirContato(B, CONTATO_B);
    const pedido = await criarPedido();
    await enviar(pedido.id);
    const [email] = para(pedido.email);
    expect(email).not.toHaveProperty('reply_to');
    expect(email!.text).toContain('Este e-mail não recebe respostas.');
    expect(JSON.stringify(email)).not.toContain(CONTATO_B);
  });

  it('contato trocado depois de uma resposta perdida não duplica o e-mail', async () => {
    const pedido = await criarPedido();
    resend.perderResposta();
    await expect(enviar(pedido.id)).rejects.toMatchObject({ repetivel: true });
    resend.normalizar();
    await definirContato(A, CONTATO_A);
    await expect(enviar(pedido.id)).resolves.toBe('enviado');
    expect(para(pedido.email)).toHaveLength(1);
    expect(await linhas(pedido.id)).toMatchObject([{ estado: 'enviado', id_externo: null }]);
  });
});

describe('e-mails do pedido: fora do estado, do prazo ou do teto', () => {
  it.each<[string, TipoEmailPedido, OpcoesPedido, string]>([
    ['pago antes do "recebido" sair', 'pedido_recebido', { status: 'pago' }, 'pedido_nao_aguarda'],
    ['pedido expirado', 'pedido_recebido', { status: 'expirado' }, 'pedido_nao_aguarda'],
    ['reserva vencida', 'pedido_recebido', { expiraMin: -1 }, 'prazo_vencido'],
    ['sem cobrança', 'pedido_recebido', { cobranca: false }, 'sem_cobranca'],
    ['pago há mais de 12 h', 'pedido_pago', { status: 'pago', pagoHaHoras: 13 }, 'prazo_vencido'],
    ['"pago" de pedido que aguarda', 'pedido_pago', {}, 'pedido_nao_pago'],
    ['"expirado" depois pago', 'pedido_expirado', { status: 'pago' }, 'pedido_nao_expirado'],
    ['expirado sem "recebido"', 'pedido_expirado', { status: 'expirado' }, 'sem_recebido'],
    [
      'expirado há mais de 12 h',
      'pedido_expirado',
      { status: 'expirado', expiradoHaHoras: 13 },
      'prazo_vencido',
    ],
    ['"cancelado" de pedido pago', 'pedido_cancelado', { status: 'pago' }, 'pedido_nao_cancelado'],
    [
      'cancelado sem pagamento',
      'pedido_cancelado',
      { status: 'cancelado', canceladoSemPagar: true },
      'pedido_nao_pago',
    ],
    [
      'cancelado há mais de 12 h',
      'pedido_cancelado',
      { status: 'cancelado', canceladoHaHoras: 13 },
      'prazo_vencido',
    ],
    ['"pago" depois cancelado', 'pedido_pago', { status: 'cancelado' }, 'pedido_nao_pago'],
    ['"enviado" sem envio', 'pedido_enviado', { status: 'pago' }, 'envio_nao_postado'],
    ['"entregue" sem envio', 'pedido_entregue', { status: 'pago' }, 'envio_nao_entregue'],
  ])('%s: ignorado', async (_caso, tipo, opcoes, motivo) => {
    const pedido = await criarPedido(opcoes);
    await expect(enviar(pedido.id, tipo)).resolves.toBe('ignorado');
    expect(await linhas(pedido.id)).toMatchObject([{ estado: 'ignorado', erro_codigo: motivo }]);
    await expect(enviar(pedido.id, tipo)).resolves.toBe('ja_concluido');
    expect(resend.chamadas).toHaveLength(0);
  });

  it('expirado com o "recebido" que não saiu: ignorado', async () => {
    const pedido = await criarPedido({ status: 'expirado' });
    await enviar(pedido.id, 'pedido_recebido');
    await expect(enviar(pedido.id, 'pedido_expirado')).resolves.toBe('ignorado');
    expect((await linhas(pedido.id))[0]).toMatchObject({ erro_codigo: 'sem_recebido' });
  });

  it.each(['aprovado', 'estornado'])(
    'expirado com pagamento %s (tardio sem saldo): ignorado',
    async (status) => {
      const pedido = await expiradoComRecebido({ cobranca: false });
      await executarSql(
        `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, id_externo,
           metodo, valor_centavos, status, estornado_fora_em)
         values ($1, $2, 'falso', gen_random_uuid(), $3, 'pix', 7000, $4,
           case when $4 = 'estornado' then now() end)`,
        [A, pedido.id, `falso_${randomUUID()}`, status],
      );
      await expect(enviar(pedido.id, 'pedido_expirado')).resolves.toBe('ignorado');
      expect((await linhas(pedido.id))[0]).toMatchObject({ erro_codigo: 'pagamento_recebido' });
      expect(resend.chamadas).toHaveLength(0);
    },
  );

  it('expirado e depois pago: os dois e-mails saem', async () => {
    const pedido = await expiradoComRecebido({ metodo: 'cartao', cobranca: false });
    await expect(enviar(pedido.id, 'pedido_expirado')).resolves.toBe('enviado');
    await executarSql(
      "update pedidos set status = 'pago', pago_em = now(), encerrado_em = null where id = $1",
      [pedido.id],
    );
    await expect(enviar(pedido.id, 'pedido_pago')).resolves.toBe('enviado');
    const [expirado, pago] = para(pedido.email);
    expect(expirado!.text).toContain('a fatura');
    expect(pago!.subject).toContain('Pagamento confirmado');
  });

  it.each<[string, TipoEmailPedido, OpcoesEnvio, string]>([
    ['já entregue', 'pedido_enviado', { estado: 'entregue' }, 'envio_nao_postado'],
    ['não entregue', 'pedido_enviado', { estado: 'nao_entregue' }, 'envio_nao_postado'],
    ['cancelado', 'pedido_enviado', { estado: 'cancelado' }, 'envio_nao_postado'],
    ['ainda postado', 'pedido_entregue', {}, 'envio_nao_entregue'],
    ['postado há mais de 12 h', 'pedido_enviado', { haHoras: 13 }, 'prazo_vencido'],
    [
      'entregue há mais de 12 h',
      'pedido_entregue',
      { estado: 'entregue', haHoras: 13 },
      'prazo_vencido',
    ],
  ])('envio %s (%s): ignorado', async (_caso, tipo, envio, motivo) => {
    const pedido = await criarPedido({ status: 'pago' });
    await criarEnvio(pedido.id, envio);
    await expect(enviar(pedido.id, tipo)).resolves.toBe('ignorado');
    expect(await linhas(pedido.id)).toMatchObject([{ estado: 'ignorado', erro_codigo: motivo }]);
    expect(resend.chamadas).toHaveLength(0);
  });

  it('envio postado antes da migração (sem data): ignorado', async () => {
    const pedido = await criarPedido({ status: 'pago' });
    const envio = await criarEnvio(pedido.id);
    await executarSql('update envios set postado_em = null where id = $1', [envio]);
    await expect(enviar(pedido.id, 'pedido_enviado')).resolves.toBe('ignorado');
    expect(await linhas(pedido.id)).toMatchObject([{ erro_codigo: 'prazo_vencido' }]);
  });

  it.each([
    [['postada', 'postada'], false],
    [['postada', 'gerada'], true],
    [['postada', 'cancelada'], true],
  ])('volumes %j: diz que é uma parte? %s', async (etiquetas, parcial) => {
    const pedido = await criarPedido({ status: 'pago' });
    await criarEnvio(pedido.id, { etiquetas });
    await expect(enviar(pedido.id, 'pedido_enviado')).resolves.toBe('enviado');
    expect(para(pedido.email)[0]!.text.includes('Uma parte do seu pedido')).toBe(parcial);
  });

  it('o 6º "recebido" ao mesmo destinatário em 24 h é ignorado, mesmo simultâneo; em outra loja, sai', async () => {
    const email = novoEmail();
    const pedidos = await Promise.all(
      // Variações com `+` caem na mesma caixa e contam juntas.
      Array.from({ length: TETO_RECEBIDOS_POR_DESTINATARIO + 1 }, (_, i) =>
        criarPedido({ email: i % 2 ? email : email.replace('@', `+${i}@`) }),
      ),
    );
    const desfechos = await Promise.all(pedidos.map((p) => enviar(p.id)));
    expect(desfechos.filter((d) => d === 'enviado')).toHaveLength(TETO_RECEBIDOS_POR_DESTINATARIO);
    const barrado = pedidos[desfechos.indexOf('ignorado')]!;
    expect(await linhas(barrado.id)).toMatchObject([{ erro_codigo: 'limite_destinatario' }]);
    expect(resend.emails).toHaveLength(TETO_RECEBIDOS_POR_DESTINATARIO);

    // O teto é do "recebido": o "pago" sai. E é por loja.
    const pago = await criarPedido({ email, status: 'pago' });
    await expect(enviar(pago.id, 'pedido_pago')).resolves.toBe('enviado');
    const naBrisa = await criarPedido({ email, loja: B });
    await expect(enviar(naBrisa.id, 'pedido_recebido', B)).resolves.toBe('enviado');
  });
});

describe('e-mails do pedido: falhas', () => {
  const executar = (pedidoId: string, attemptsMade: number) =>
    worker.get(TarefasEmails, { strict: false }).executar({
      name: TAREFA_ENVIAR_EMAIL_PEDIDO,
      id: 'teste',
      data: { tenantId: A, pedidoId, tipo: 'pedido_recebido' },
      attemptsMade,
      opts: { attempts: 12 },
    });

  it('5xx mantém pendente e sobe para a fila; na última tentativa, vira falhou', async () => {
    const pedido = await criarPedido();
    resend.falharCom(503);
    const erro = await executar(pedido.id, 10).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(erro!.name).toBe('ErroProvedorEmail');
    expect(erro!.message).not.toContain(pedido.email);
    expect(await linhas(pedido.id)).toMatchObject([
      { estado: 'pendente', erro_codigo: 'provedor_indisponivel' },
    ]);
    await expect(executar(pedido.id, 11)).rejects.toThrow();
    expect(await linhas(pedido.id)).toMatchObject([
      { estado: 'falhou', erro_codigo: 'provedor_indisponivel' },
    ]);
    resend.normalizar();
    await expect(executar(pedido.id, 0)).resolves.toBe('ja_concluido');
    expect(resend.emails).toHaveLength(0);
  });

  it('401 vira falhou na hora, sem repetir', async () => {
    const pedido = await criarPedido();
    resend.falharCom(401, 'invalid_api_key');
    await expect(executar(pedido.id, 0)).resolves.toBe('falhou');
    expect(await linhas(pedido.id)).toMatchObject([
      { estado: 'falhou', erro_codigo: 'credenciais_invalidas' },
    ]);
  });

  it('job que o BullMQ encerrou por travar: a linha pendente vira falhou', async () => {
    const pedido = await criarPedido();
    resend.falharCom(503);
    await expect(executar(pedido.id, 0)).rejects.toThrow();
    await worker.get(TarefasEmails, { strict: false }).encerrarTravado({
      name: TAREFA_ENVIAR_EMAIL_PEDIDO,
      id: 'teste',
      data: { tenantId: A, pedidoId: pedido.id, tipo: 'pedido_recebido' },
    });
    expect(await linhas(pedido.id)).toMatchObject([
      { estado: 'falhou', erro_codigo: 'envio_interrompido' },
    ]);
  });

  it('job malformado ou desconhecido não repete', async () => {
    const tarefas = worker.get(TarefasEmails, { strict: false });
    const base = { id: 'x', attemptsMade: 0, opts: { attempts: 12 } };
    for (const job of [
      {
        ...base,
        name: 'outra',
        data: { tenantId: A, pedidoId: randomUUID(), tipo: 'pedido_pago' },
      },
      { ...base, name: TAREFA_ENVIAR_EMAIL_PEDIDO, data: { pedidoId: randomUUID() } },
    ]) {
      await expect(tarefas.executar(job)).rejects.toMatchObject({ name: 'UnrecoverableError' });
    }
  });
});

describe('e-mails do pedido: isolamento entre lojas', () => {
  it('job da loja A com o pedido da B: nada é enviado nem gravado', async () => {
    const daBrisa = await criarPedido({ loja: B });
    await criarEnvio(daBrisa.id, {}, B);
    for (const tipo of tipoEmailPedidoSchema.options) {
      await expect(enviar(daBrisa.id, tipo, A)).resolves.toBe('ignorado');
    }
    expect(resend.chamadas).toHaveLength(0);
    expect(await linhas(daBrisa.id, A)).toEqual([]);
    expect(await linhas(daBrisa.id, B)).toEqual([]);
  });
});
