import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  cancelamentoConflitoSchema,
  type MetodoPagamento,
  type PapelLojista,
  papelLojistaSchema,
  pedidoDetalhePainelSchema,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { DadosJobEvento } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { REDIS } from '../../src/infra/redis/redis.module.js';
import { CobrancaPedidoConsumidor } from '../../src/modules/pagamentos/cobranca-pedido.consumidor.js';
import { ConfirmacaoPagamentoService } from '../../src/modules/pagamentos/confirmacao-pagamento.service.js';
import {
  EVENTO_ESTORNO_FALHOU,
  EVENTO_ESTORNO_SOLICITADO,
} from '../../src/modules/pagamentos/estorno-pagamento.js';
import { EstornoPagamentoConsumidor } from '../../src/modules/pagamentos/estorno-pagamento.consumidor.js';
import { EstornoPagamentoService } from '../../src/modules/pagamentos/estorno-pagamento.service.js';
import {
  ErroProvedorPagamento,
  type ProvedorPagamento,
} from '../../src/modules/pagamentos/provedor-pagamento.js';
import { ProvedorPagamentoFalso } from '../../src/modules/pagamentos/provedor-pagamento-falso.js';
import { PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { resolvedorCom } from '../apoio/pagamentos.js';

// Cancelar pedido pago (etapa 5, fatia 9a; decisão 0008), com o provedor falso. Lojas próprias: os
// outros arquivos de teste dividem o banco. A disputa com a compra da etiqueta fica em
// frete/envios.e2e.spec.ts, que tem o Melhor Envio falso.
const PRECO = 5000;
const FRETE = 2000;
const ESTOQUE = 10;
/** Quantidade de cada variação no pedido. */
const QUANTIDADES = [1, 3];
const TOTAL = PRECO * 4 + FRETE;

interface Loja {
  id: string;
  usuarios: Record<PapelLojista, string>;
}

let app: NestFastifyApplication;
let pool: pg.Pool;
let poolPlataforma: pg.Pool;
let contexto: ContextoRequisicao;
let pedidosService: PedidosService;
let provedor: ProvedorPagamentoFalso;
let cobranca: CobrancaPedidoConsumidor;
let confirmacao: ConfirmacaoPagamentoService;
let estornos: EstornoPagamentoService;
let loja: Loja;
let outraLoja: Loja;

const consultar = <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) =>
  naLoja(pool, loja.id, async (c) => (await c.query<T>(sql, params)).rows);

const comoJob = <T>(fn: () => Promise<T>) =>
  executarJobDaLoja(contexto, { tenantId: loja.id }, null, fn);

async function novaLoja(): Promise<Loja> {
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Cancelamento', $1, '11222333000181', 'ativa') returning id`,
    [`cancela-${randomUUID().slice(0, 8)}`],
  );
  const id = rows[0]!.id;
  const usuarios = {} as Loja['usuarios'];
  for (const papel of papelLojistaSchema.options) {
    const usuario = randomUUID();
    await poolPlataforma.query(
      'insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)',
      [usuario, papel, `${usuario}@teste.local`],
    );
    await naLoja(poolPlataforma, id, (c) =>
      c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
        id,
        usuario,
        papel,
      ]),
    );
    usuarios[papel] = usuario;
  }
  await naLoja(pool, id, (c) =>
    c.query(
      `insert into integracoes_loja
         (tenant_id, categoria, provedor, ambiente, ativa, status_conexao, testada_em)
       values ($1, 'pagamento', 'falso', 'sandbox', true, 'ok', now())`,
      [id],
    ),
  );
  return { id, usuarios };
}

async function novaVariacao(): Promise<string> {
  const produto = await app.inject({
    method: 'POST',
    url: '/painel/produtos',
    headers: comoLojista(loja.usuarios.dono, loja.id),
    payload: {
      nome: `Cancelamento ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [
        {
          custoCentavos: 1000,
          pesoG: 450,
          alturaMm: 40,
          larguraMm: 280,
          comprimentoMm: 350,
          precoCentavos: PRECO,
          estoqueInicial: ESTOQUE,
        },
      ],
    },
  });
  expect(produto.statusCode, produto.body).toBe(201);
  return produtoPainelRespostaSchema.parse(produto.json()).variacoes[0]!.id;
}

/** Pedido de duas variações, aguardando pagamento. */
async function novoPedido(metodoPagamento: MetodoPagamento = 'pix') {
  const variacoes = [await novaVariacao(), await novaVariacao()];
  const pedido = await executarTransacao(pool, loja.id, (tx) =>
    pedidosService.criar(tx, {
      tenantId: loja.id,
      metodoPagamento,
      cliente: {
        email: 'ana@exemplo.com',
        nome: 'Ana Souza',
        cpf: '12345678909',
        telefone: '11987654321',
      },
      endereco: {
        cep: '01310100',
        logradouro: 'Av. Paulista',
        numero: '1000',
        bairro: 'Bela Vista',
        cidade: 'São Paulo',
        uf: 'SP',
      },
      chaveIdempotencia: randomUUID(),
      hashCorpo: 'a'.repeat(64),
      carrinhoResumo: 'b'.repeat(64),
      freteCentavos: FRETE,
      itens: variacoes.map((variacaoId, i) => ({
        variacaoId,
        produtoNome: 'Camiseta',
        variacaoDescricao: '',
        sku: null,
        precoUnitarioCentavos: PRECO,
        quantidade: QUANTIDADES[i]!,
      })),
    }),
  );
  return { pedidoId: pedido.id, variacoes };
}

const confirmar = (idExterno: string) =>
  comoJob(() => confirmacao.confirmarCobranca(loja.id, 'falso', idExterno));

/** Pedido com a cobrança criada e paga no provedor falso. `tardio`: confirmada depois de expirar. */
async function pedidoPago(opcoes: { metodo?: MetodoPagamento; tardio?: boolean } = {}) {
  const { pedidoId, variacoes } = await novoPedido(opcoes.metodo);
  const evento: DadosJobEvento = {
    tenantId: loja.id,
    eventoId: randomUUID(),
    tipo: 'pedido.criado',
    agregadoId: pedidoId,
    dados: { pedidoId },
  };
  await executarJobDaLoja(contexto, evento, null, () => cobranca.tratar(evento));
  const [pagamento] = await consultar<{ id: string; id_externo: string }>(
    'select id, id_externo from pagamentos where pedido_id = $1',
    [pedidoId],
  );
  const { id: pagamentoId, id_externo: idExterno } = pagamento!;
  expect(await comoJob(() => provedor.simularPagamento(idExterno))).toBe(true);
  if (opcoes.tardio) {
    await executarTransacao(pool, loja.id, (tx) =>
      pedidosService.transicionar(tx, loja.id, pedidoId, 'expirado'),
    );
  }
  expect(await confirmar(idExterno)).toBe('aprovado');
  return { pedidoId, variacoes, pagamentoId, idExterno };
}

const cancelar = (pedidoId: string, papel: PapelLojista = 'dono', daLoja: Loja = loja) =>
  app.inject({
    method: 'POST',
    url: `/painel/pedidos/${pedidoId}/cancelar`,
    headers: comoLojista(daLoja.usuarios[papel], daLoja.id),
  });

async function detalhe(pedidoId: string) {
  const resposta = await app.inject({
    method: 'GET',
    url: `/painel/pedidos/${pedidoId}`,
    headers: comoLojista(loja.usuarios.dono, loja.id),
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return pedidoDetalhePainelSchema.parse(resposta.json());
}

const saldos = async (variacoes: string[]) =>
  Promise.all(
    variacoes.map(
      async (id) =>
        (
          await consultar<{ disponivel: number; reservado: number }>(
            'select disponivel, reservado from estoque_saldos where variacao_id = $1',
            [id],
          )
        )[0],
    ),
  );
const CHEIO = [
  { disponivel: ESTOQUE, reservado: 0 },
  { disponivel: ESTOQUE, reservado: 0 },
];
const VENDIDO = QUANTIDADES.map((q) => ({ disponivel: ESTOQUE - q, reservado: 0 }));

/** Entradas de estoque que vieram do pedido, em ordem de quantidade. */
const entradas = (pedidoId: string) =>
  consultar<{ quantidade: number; saldo_apos: number; origem: string; ator_id: string }>(
    `select quantidade, saldo_apos, origem, ator_id from estoque_movimentacoes
     where referencia_id = $1 and tipo = 'entrada' order by quantidade`,
    [pedidoId],
  );

const eventos = (tipo: string, agregadoId: string) =>
  consultar<{ id: string; dados: Record<string, unknown> }>(
    'select id, dados from outbox_eventos where tipo = $1 and agregado_id = $2 order by criado_em, id',
    [tipo, agregadoId],
  );

const linhaPedido = async (pedidoId: string) =>
  (
    await consultar<{ status: string; pago_em: Date | null; encerrado_em: Date | null }>(
      'select status, pago_em, encerrado_em from pedidos where id = $1',
      [pedidoId],
    )
  )[0]!;

const linhaPagamento = async (pagamentoId: string) =>
  (
    await consultar<Record<string, unknown>>(
      `select status, divergencia, valor_recebido_centavos, estorno_estado, estorno_erro_codigo
       from pagamentos where id = $1`,
      [pagamentoId],
    )
  )[0]!;

const acoes = async (alvo: string) =>
  consultar<{ acao: string; ator_id: string | null; dados: unknown }>(
    'select acao, ator_id, dados from auditoria_loja where alvo = $1 order by criado_em, id',
    [alvo],
  );

async function processarEstorno(pagamentoId: string, servico = estornos) {
  const linha = (await eventos(EVENTO_ESTORNO_SOLICITADO, pagamentoId)).at(-1)!;
  const job: DadosJobEvento = {
    tenantId: loja.id,
    eventoId: linha.id,
    tipo: EVENTO_ESTORNO_SOLICITADO,
    agregadoId: pagamentoId,
    dados: linha.dados,
  };
  return executarJobDaLoja(contexto, job, job.eventoId, () =>
    new EstornoPagamentoConsumidor(servico).estornar(job),
  );
}

/** Envio do pedido com uma etiqueta no estado dado, gravado direto no banco. */
async function inserirEnvio(pedidoId: string, estado: string, etiqueta: string) {
  const [envio] = await consultar<{ id: string }>(
    `insert into envios (tenant_id, pedido_id, provedor, servico_id, nome, volumes, documento_tipo,
       estado, solicitado_em, cancelamento_solicitado_em)
     values ($1, $2, 'melhor_envio', '1', 'PAC', '[]', 'declaracao', $3, now(), now()) returning id`,
    [loja.id, pedidoId, estado],
  );
  await consultar(
    `insert into envio_etiquetas (tenant_id, envio_id, volume, id_externo, estado)
     values ($1, $2, 0, $3, $4)`,
    [loja.id, envio!.id, etiqueta === 'pendente' ? null : randomUUID(), etiqueta],
  );
  return envio!.id;
}

/** Recusado com o motivo (também no detalhe) e nada gravado. */
async function recusado(pedidoId: string, motivo: string, variacoes?: string[]) {
  const antes = await linhaPedido(pedidoId);
  expect((await detalhe(pedidoId)).cancelamento).toEqual({ permitido: false, motivo });
  const resposta = await cancelar(pedidoId);
  expect(resposta.statusCode, resposta.body).toBe(409);
  expect(cancelamentoConflitoSchema.parse(resposta.json()).motivo).toBe(motivo);
  expect(await linhaPedido(pedidoId)).toEqual(antes);
  expect(await entradas(pedidoId)).toEqual([]);
  expect(await eventos('pedido.cancelado', pedidoId)).toEqual([]);
  expect(await acoes(`pedido:${pedidoId}`)).toEqual([]);
  const comEstorno = await consultar(
    'select id from pagamentos where pedido_id = $1 and estorno_estado is not null',
    [pedidoId],
  );
  expect(comEstorno).toEqual([]);
  if (variacoes) expect(await saldos(variacoes)).toEqual(VENDIDO);
}

beforeAll(async () => {
  app = await criarApp();
  const urls = inject('bancoE2E');
  pool = new pg.Pool({ connectionString: urls.urlApp, max: 4 });
  poolPlataforma = new pg.Pool({ connectionString: urls.urlPlataforma, max: 2 });
  const banco = app.get(BancoLoja);
  contexto = app.get(ContextoRequisicao);
  pedidosService = app.get(PedidosService, { strict: false });
  provedor = app.get(ProvedorPagamentoFalso, { strict: false });
  cobranca = new CobrancaPedidoConsumidor(banco, contexto, resolvedorCom(provedor));
  confirmacao = new ConfirmacaoPagamentoService(
    banco,
    pedidosService,
    resolvedorCom(provedor),
    contexto,
  );
  estornos = app.get(EstornoPagamentoService, { strict: false });
  loja = await novaLoja();
  outraLoja = await novaLoja();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await poolPlataforma?.end();
});

describe('cancelar pedido pago', () => {
  it.each(['pix', 'cartao'] as const)(
    '%s: cancela, devolve o estoque e o worker conclui o estorno',
    async (metodo) => {
      const { pedidoId, variacoes, pagamentoId, idExterno } = await pedidoPago({ metodo });
      expect(await saldos(variacoes)).toEqual(VENDIDO);
      const { pago_em: pagoEm } = await linhaPedido(pedidoId);
      expect((await detalhe(pedidoId)).cancelamento).toEqual({ permitido: true, motivo: null });

      const resposta = await cancelar(pedidoId, 'gerente');
      expect(resposta.statusCode, resposta.body).toBe(202);
      expect(resposta.headers['cache-control']).toBe('no-store');
      expect(pedidoDetalhePainelSchema.parse(resposta.json())).toMatchObject({
        status: 'cancelado',
        pagoEm: pagoEm!.toISOString(),
        encerradoEm: expect.any(String) as string,
        aDevolver: true,
        cancelamento: { permitido: false, motivo: 'nao_pago' },
        pagamentos: [
          {
            id: pagamentoId,
            status: 'aprovado',
            divergencia: 'pedido_cancelado',
            valorRecebidoCentavos: TOTAL,
            estorno: { estado: 'solicitado' },
            estornavel: false,
          },
        ],
      });

      expect(await saldos(variacoes)).toEqual(CHEIO);
      expect(await entradas(pedidoId)).toEqual(
        QUANTIDADES.map((quantidade) => ({
          quantidade,
          saldo_apos: ESTOQUE,
          origem: 'pedido',
          ator_id: loja.usuarios.gerente,
        })),
      );
      expect(await eventos('pedido.cancelado', pedidoId)).toHaveLength(1);
      expect(await eventos(EVENTO_ESTORNO_SOLICITADO, pagamentoId)).toHaveLength(1);
      // A loja não recebe o aviso de pagamento divergente do que ela mesma fez.
      expect(await eventos('pagamento.divergente', pagamentoId)).toEqual([]);
      expect(await acoes(`pedido:${pedidoId}`)).toEqual([
        {
          acao: 'pedido.cancelado',
          ator_id: loja.usuarios.gerente,
          dados: { status_anterior: 'pago', status_novo: 'cancelado' },
        },
      ]);

      expect(await processarEstorno(pagamentoId)).toBe('concluido');
      expect(await linhaPagamento(pagamentoId)).toMatchObject({
        status: 'estornado',
        estorno_estado: 'concluido',
      });
      expect((await comoJob(() => provedor.consultarCobranca(idExterno)))?.status).toBe(
        'estornado',
      );
      expect((await detalhe(pedidoId)).aDevolver).toBe(false);
    },
  );

  it('dois cancelamentos ao mesmo tempo: um só estorno e uma só volta de estoque', async () => {
    const { pedidoId, variacoes, pagamentoId } = await pedidoPago();
    const respostas = await Promise.all([cancelar(pedidoId), cancelar(pedidoId, 'gerente')]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    const recusada = respostas.find((r) => r.statusCode === 409)!;
    expect(cancelamentoConflitoSchema.parse(recusada.json()).motivo).toBe('nao_pago');
    expect(await saldos(variacoes)).toEqual(CHEIO);
    expect(await entradas(pedidoId)).toHaveLength(2);
    expect(await eventos(EVENTO_ESTORNO_SOLICITADO, pagamentoId)).toHaveLength(1);
    expect(await eventos('pedido.cancelado', pedidoId)).toHaveLength(1);
  });

  it('pago com atraso: devolve só a reserva baixada, não a que já tinha sido liberada', async () => {
    const { pedidoId, variacoes } = await pedidoPago({ tardio: true });
    expect(await saldos(variacoes)).toEqual(VENDIDO);
    const resposta = await cancelar(pedidoId);
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect(await saldos(variacoes)).toEqual(CHEIO);
    expect(await entradas(pedidoId)).toHaveLength(2);
  });

  it('dinheiro já devolvido no provedor: cancela sem outro estorno', async () => {
    const { pedidoId, variacoes, pagamentoId, idExterno } = await pedidoPago();
    await consultar("update cobrancas_falsas set status = 'estornado' where id_externo = $1", [
      idExterno,
    ]);
    expect(await confirmar(idExterno)).toBe('estornado_fora');
    expect((await detalhe(pedidoId)).cancelamento).toEqual({ permitido: true, motivo: null });
    const resposta = await cancelar(pedidoId);
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect((await linhaPedido(pedidoId)).status).toBe('cancelado');
    expect(await saldos(variacoes)).toEqual(CHEIO);
    expect(await eventos(EVENTO_ESTORNO_SOLICITADO, pagamentoId)).toEqual([]);
    expect(await linhaPagamento(pagamentoId)).toMatchObject({
      status: 'estornado',
      divergencia: null,
      estorno_estado: null,
    });
  });

  it('estorno recusado: o pedido segue cancelado, o aviso sai e só o dono tenta de novo', async () => {
    const { pedidoId, variacoes, pagamentoId } = await pedidoPago();
    expect((await cancelar(pedidoId, 'gerente')).statusCode).toBe(202);
    const recusa: Pick<ProvedorPagamento, 'nome' | 'estornar'> = {
      nome: provedor.nome,
      estornar: () =>
        Promise.reject(new ErroProvedorPagamento('estorno_recusado', 'Recusado.', false)),
    };
    const comRecusa = new EstornoPagamentoService(
      app.get(BancoLoja),
      contexto,
      resolvedorCom(recusa as ProvedorPagamento),
      app.get(REDIS),
    );
    expect(await processarEstorno(pagamentoId, comRecusa)).toBe('falhou');
    expect(await eventos(EVENTO_ESTORNO_FALHOU, pagamentoId)).toHaveLength(1);
    expect((await linhaPedido(pedidoId)).status).toBe('cancelado');
    expect(await saldos(variacoes)).toEqual(CHEIO);

    const tentarDeNovo = (papel: PapelLojista) =>
      app.inject({
        method: 'POST',
        url: `/painel/pedidos/${pedidoId}/pagamentos/${pagamentoId}/estornar`,
        headers: comoLojista(loja.usuarios[papel], loja.id),
      });
    expect((await tentarDeNovo('gerente')).statusCode).toBe(403);
    expect((await tentarDeNovo('dono')).statusCode).toBe(202);
    expect(await processarEstorno(pagamentoId)).toBe('concluido');
  });

  it('envio que falhou sem etiqueta no provedor não impede e fica cancelado', async () => {
    const { pedidoId } = await pedidoPago();
    const envioId = await inserirEnvio(pedidoId, 'falhou', 'pendente');
    expect((await cancelar(pedidoId)).statusCode).toBe(202);
    const [envio] = await consultar<{ estado: string }>('select estado from envios where id = $1', [
      envioId,
    ]);
    expect(envio!.estado).toBe('cancelado');
    expect((await acoes(`pedido:${pedidoId}`)).map((a) => a.acao).sort()).toEqual([
      'envio.cancelado',
      'pedido.cancelado',
    ]);
  });
});

describe('recusas', () => {
  it('nao_pago: aguardando pagamento', async () => {
    const { pedidoId } = await novoPedido();
    await recusado(pedidoId, 'nao_pago');
  });

  it.each([
    ['solicitado', 'pendente', 'etiqueta_ativa'],
    ['comprado', 'comprada', 'etiqueta_ativa'],
    ['gerado', 'gerada', 'etiqueta_ativa'],
    ['cancelamento_solicitado', 'gerada', 'etiqueta_ativa'],
    ['falhou', 'no_carrinho', 'etiqueta_ativa'],
    ['falhou', 'postada', 'ja_enviado'],
    ['postado', 'postada', 'ja_enviado'],
    ['entregue', 'entregue', 'ja_enviado'],
    ['nao_entregue', 'nao_entregue', 'ja_enviado'],
  ])('envio %s com etiqueta %s: %s', async (estado, etiqueta, motivo) => {
    const { pedidoId, variacoes } = await pedidoPago();
    const envioId = await inserirEnvio(pedidoId, estado, etiqueta);
    await recusado(pedidoId, motivo, variacoes);
    const [envio] = await consultar<{ estado: string }>('select estado from envios where id = $1', [
      envioId,
    ]);
    expect(envio!.estado).toBe(estado);
  });

  it('contestacao_aberta: o envio que falhou também fica como estava', async () => {
    const { pedidoId, variacoes, pagamentoId } = await pedidoPago();
    await consultar(
      "update pagamentos set contestacao = 'aberta', contestacao_em = now() where id = $1",
      [pagamentoId],
    );
    const envioId = await inserirEnvio(pedidoId, 'falhou', 'pendente');
    await recusado(pedidoId, 'contestacao_aberta', variacoes);
    const [envio] = await consultar<{ estado: string }>('select estado from envios where id = $1', [
      envioId,
    ]);
    expect(envio!.estado).toBe('falhou');
  });

  it('pagamento_indisponivel: provedor desconectado ou nenhum pagamento', async () => {
    const { pedidoId, variacoes } = await novoPedido();
    await executarTransacao(pool, loja.id, (tx) =>
      pedidosService.transicionar(tx, loja.id, pedidoId, 'pago'),
    );
    await recusado(pedidoId, 'pagamento_indisponivel', variacoes);
    // A loja não tem integração com o Asaas.
    await consultar(
      `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, id_externo,
         metodo, valor_centavos, status)
       values ($1, $2, 'asaas', gen_random_uuid(), $3, 'pix', $4, 'aprovado')`,
      [loja.id, pedidoId, `pay_${randomUUID()}`, TOTAL],
    );
    await recusado(pedidoId, 'pagamento_indisponivel', variacoes);
  });

  it('reservas que não cobrem os itens: erro e nada gravado', async () => {
    const { pedidoId, variacoes, pagamentoId } = await pedidoPago();
    await consultar(
      "update reservas_estoque set status = 'liberada' where pedido_id = $1 and variacao_id = $2",
      [pedidoId, variacoes[0]],
    );
    expect((await cancelar(pedidoId)).statusCode).toBe(500);
    expect((await linhaPedido(pedidoId)).status).toBe('pago');
    expect(await saldos(variacoes)).toEqual(VENDIDO);
    expect((await linhaPagamento(pagamentoId)).estorno_estado).toBeNull();
  });
});

describe('acesso', () => {
  it('operador e somente leitura: 403; pedido de outra loja ou inexistente: 404', async () => {
    const { pedidoId } = await pedidoPago();
    expect((await cancelar(pedidoId, 'operador')).statusCode).toBe(403);
    expect((await cancelar(pedidoId, 'somente_leitura')).statusCode).toBe(403);
    expect((await cancelar(pedidoId, 'dono', outraLoja)).statusCode).toBe(404);
    expect((await cancelar(randomUUID())).statusCode).toBe(404);
    expect((await linhaPedido(pedidoId)).status).toBe('pago');
  });
});
