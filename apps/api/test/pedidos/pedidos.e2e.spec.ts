import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  estoqueMovimentacoes,
  estoqueSaldos,
  pedidos,
  produtos,
  variacoes,
} from '../../src/infra/banco/schema/index.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao, type Transacao } from '../../src/infra/banco/transacao.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { EstoqueService } from '../../src/modules/catalogo/estoque.service.js';
import {
  type NovoPedido,
  PedidosService,
  ReservasInconsistentesError,
  SemSaldoError,
  TransicaoInvalidaError,
} from '../../src/modules/pedidos/pedidos.service.js';
import { codigoDoErro, naLoja } from '../apoio/banco.js';
import { eq } from 'drizzle-orm';

// Pedidos e reservas (etapa 4b, fatia 2; decisão 0006): serviço sobre o banco real, papel app.
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;
const SEM_PERMISSAO = '42501';

let poolApp: pg.Pool;
const estoque = new EstoqueService(null as unknown as BancoLoja, new ContextoRequisicao());
const servico = new PedidosService(estoque);

beforeAll(() => {
  poolApp = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 12 });
});
afterAll(() => poolApp.end());

const naLojaTx = <T>(tenantId: string, fn: (tx: Transacao) => Promise<T>) =>
  executarTransacao(poolApp, tenantId, fn);

/** Produto com uma variação e o saldo pedido, só para este teste. */
async function variacaoComSaldo(tenantId: string, saldo: number, precoCentavos = 5000) {
  return naLojaTx(tenantId, async (tx) => {
    const sufixo = randomUUID().slice(0, 8);
    const [produto] = await tx
      .insert(produtos)
      .values({ tenantId, nome: `Camiseta ${sufixo}`, slug: `camiseta-${sufixo}` })
      .returning();
    const [variacao] = await tx
      .insert(variacoes)
      .values({
        tenantId,
        produtoId: produto!.id,
        sku: `CAM-${sufixo}`,
        assinatura: '',
        precoCentavos,
      })
      .returning();
    await tx
      .insert(estoqueSaldos)
      .values({ tenantId, variacaoId: variacao!.id, disponivel: saldo });
    return variacao!.id;
  });
}

function novoPedido(
  tenantId: string,
  itens: { variacaoId: string; quantidade: number }[],
  metodo: 'pix' | 'cartao' = 'pix',
): NovoPedido {
  return {
    tenantId,
    metodoPagamento: metodo,
    cliente: {
      email: 'ana@exemplo.com',
      nome: 'Ana Souza',
      cpf: '52998224725',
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
    freteCentavos: 1500,
    itens: itens.map((i) => ({
      ...i,
      produtoNome: 'Camiseta',
      variacaoDescricao: '',
      sku: null,
      precoUnitarioCentavos: 5000,
    })),
  };
}

async function saldo(tenantId: string, variacaoId: string) {
  return naLojaTx(tenantId, async (tx) => {
    const [s] = await tx
      .select()
      .from(estoqueSaldos)
      .where(eq(estoqueSaldos.variacaoId, variacaoId));
    return { disponivel: s!.disponivel, reservado: s!.reservado };
  });
}

async function tiposMovimentacao(tenantId: string, variacaoId: string) {
  return naLojaTx(tenantId, async (tx) =>
    (
      await tx
        .select({ tipo: estoqueMovimentacoes.tipo })
        .from(estoqueMovimentacoes)
        .where(eq(estoqueMovimentacoes.variacaoId, variacaoId))
        .orderBy(estoqueMovimentacoes.criadoEm)
    ).map((m) => m.tipo),
  );
}

async function eventos(tenantId: string, pedidoId: string) {
  return naLoja(
    poolApp,
    tenantId,
    async (c) =>
      (
        await c.query<{ tipo: string; dados: Record<string, unknown> }>(
          'select tipo, dados from outbox_eventos where agregado_id = $1 order by criado_em',
          [pedidoId],
        )
      ).rows,
  );
}

describe('pedidos: criação', () => {
  it('cria o pedido com itens, reservas, totais, validade e o evento sem dado pessoal', async () => {
    const v1 = await variacaoComSaldo(A, 5);
    const v2 = await variacaoComSaldo(A, 5);
    const agora = new Date();
    const pedido = await naLojaTx(A, (tx) =>
      servico.criar(
        tx,
        novoPedido(A, [
          { variacaoId: v1, quantidade: 2 },
          { variacaoId: v2, quantidade: 1 },
        ]),
        agora,
      ),
    );

    expect(pedido.status).toBe('aguardando_pagamento');
    expect(pedido.subtotalCentavos).toBe(15000);
    expect(pedido.totalCentavos).toBe(16500);
    expect(pedido.itens).toHaveLength(2);
    expect(new Date(pedido.expiraEm).getTime() - agora.getTime()).toBe(30 * 60_000);
    expect(await saldo(A, v1)).toEqual({ disponivel: 3, reservado: 2 });

    const evs = await eventos(A, pedido.id);
    expect(evs.map((e) => e.tipo)).toEqual(['pedido.criado']);
    expect(JSON.stringify(evs[0]!.dados)).not.toMatch(/52998224725|ana@exemplo|Ana Souza/);
  });

  it('cartão reserva por 30 minutos (página externa do provedor; etapa 5, fatia 4a)', async () => {
    const v = await variacaoComSaldo(A, 1);
    const agora = new Date();
    const pedido = await naLojaTx(A, (tx) =>
      servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade: 1 }], 'cartao'), agora),
    );
    expect(new Date(pedido.expiraEm).getTime() - agora.getTime()).toBe(30 * 60_000);
  });

  it('sem saldo para um item: lista as variações em falta e desfaz tudo', async () => {
    const comSaldo = await variacaoComSaldo(A, 5);
    const semSaldo = await variacaoComSaldo(A, 1);
    const erro = await naLojaTx(A, (tx) =>
      servico.criar(
        tx,
        novoPedido(A, [
          { variacaoId: comSaldo, quantidade: 1 },
          { variacaoId: semSaldo, quantidade: 2 },
        ]),
      ),
    ).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(SemSaldoError);
    expect((erro as SemSaldoError).variacaoIds).toEqual([semSaldo]);
    expect(await saldo(A, comSaldo)).toEqual({ disponivel: 5, reservado: 0 });
    expect(await tiposMovimentacao(A, comSaldo)).toEqual([]);
  });

  it('número sequencial por loja, sem colisão com pedidos simultâneos', async () => {
    const v = await variacaoComSaldo(A, 100);
    const numeros = await Promise.all(
      Array.from({ length: 8 }, () =>
        naLojaTx(A, (tx) => servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade: 1 }]))),
      ),
    ).then((ps) => ps.map((p) => p.numero).sort((a, b) => a - b));
    expect(new Set(numeros).size).toBe(8);
    // Sem buraco nem repetição no intervalo. Outros arquivos (o checkout) criam pedidos da mesma
    // loja ao mesmo tempo, então o intervalo pode ter números além destes 8.
    const noIntervalo = await naLoja(poolApp, A, (cliente) =>
      cliente.query<{ total: string; distintos: string }>(
        'select count(*) as total, count(distinct numero) as distintos from pedidos where numero between $1 and $2',
        [numeros[0], numeros.at(-1)],
      ),
    );
    const esperado = String(numeros.at(-1)! - numeros[0]! + 1);
    expect(noIntervalo.rows[0]).toEqual({ total: esperado, distintos: esperado });

    // A numeração da B é independente da A.
    const vb = await variacaoComSaldo(B, 1);
    const daB = await naLojaTx(B, (tx) =>
      servico.criar(tx, novoPedido(B, [{ variacaoId: vb, quantidade: 1 }])),
    );
    expect(daB.numero).toBeLessThan(numeros.at(-1)!);
  });

  it('saldo 1 e 10 pedidos simultâneos: exatamente 1 reserva', async () => {
    const v = await variacaoComSaldo(A, 1);
    const resultados = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        naLojaTx(A, (tx) => servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade: 1 }]))),
      ),
    );
    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const falhas = resultados.filter((r) => r.status === 'rejected');
    expect(falhas.every((r) => r.reason instanceof SemSaldoError)).toBe(true);
    expect(await saldo(A, v)).toEqual({ disponivel: 0, reservado: 1 });
  });

  it('mesma chave de idempotência na mesma loja é recusada pelo banco', async () => {
    const v = await variacaoComSaldo(A, 5);
    const dados = novoPedido(A, [{ variacaoId: v, quantidade: 1 }]);
    await naLojaTx(A, (tx) => servico.criar(tx, dados));
    const erro = await naLojaTx(A, (tx) => servico.criar(tx, dados)).catch((e: unknown) => e);
    // O Drizzle embrulha o erro do pg: o código fica em `cause`.
    expect((erro as { cause?: { code?: string } }).cause?.code).toBe('23505');
  });
});

describe('pedidos: transições e reservas', () => {
  async function pedidoReservado(quantidade = 2) {
    const v = await variacaoComSaldo(A, 5);
    const pedido = await naLojaTx(A, (tx) =>
      servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade }])),
    );
    return { v, pedido };
  }

  it('pago baixa a reserva (sai do reservado) e grava pedido.pago; repetir não duplica', async () => {
    const { v, pedido } = await pedidoReservado();
    expect(await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'pago'))).toBe(true);
    expect(await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'pago'))).toBe(false);

    expect(await saldo(A, v)).toEqual({ disponivel: 3, reservado: 0 });
    expect(await tiposMovimentacao(A, v)).toEqual(['reserva', 'baixa']);
    expect((await eventos(A, pedido.id)).map((e) => e.tipo)).toEqual([
      'pedido.criado',
      'pedido.pago',
    ]);
    const lido = await pedidoSobRls(A, pedido.id);
    expect(lido?.status).toBe('pago');
  });

  it('expirado e cancelado devolvem ao disponível; repetir não duplica', async () => {
    for (const para of ['expirado', 'cancelado'] as const) {
      const { v, pedido } = await pedidoReservado();
      await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, para));
      await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, para));
      expect(await saldo(A, v)).toEqual({ disponivel: 5, reservado: 0 });
      expect(await tiposMovimentacao(A, v)).toEqual(['reserva', 'liberacao']);
    }
  });

  it('pagamento sobre pedido cancelado é transição inválida e não mexe no estoque', async () => {
    const { v, pedido } = await pedidoReservado();
    await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'cancelado'));
    await expect(
      naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'pago')),
    ).rejects.toBeInstanceOf(TransicaoInvalidaError);
    expect(await saldo(A, v)).toEqual({ disponivel: 5, reservado: 0 });
  });

  it('pago a partir de expirado reserva de novo e baixa (fatia 5)', async () => {
    const { v, pedido } = await pedidoReservado();
    await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'expirado'));
    expect(await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'pago'))).toBe(true);

    expect(await saldo(A, v)).toEqual({ disponivel: 3, reservado: 0 });
    // Reserva e baixa nascem na mesma transação (mesmo instante): a ordem entre elas não importa.
    expect((await tiposMovimentacao(A, v)).sort()).toEqual(
      ['baixa', 'liberacao', 'reserva', 'reserva'].sort(),
    );
    const reservas = await naLojaTx(A, (tx) => estoque.reservasDoPedido(tx, A, pedido.id));
    expect(reservas.map((r) => r.status).sort()).toEqual(['baixada', 'liberada']);
    expect((await eventos(A, pedido.id)).map((e) => e.tipo)).toEqual([
      'pedido.criado',
      'pedido.expirado',
      'pedido.pago',
    ]);
    expect((await pedidoSobRls(A, pedido.id))?.status).toBe('pago');
  });

  it('pago a partir de expirado sem saldo lança SemSaldoError e a transação desfaz tudo', async () => {
    const { v, pedido } = await pedidoReservado(2);
    await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'expirado'));
    // Outro pedido leva quase tudo: sobra 1 de 5, e este precisa de 2.
    await naLojaTx(A, (tx) => servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade: 4 }])));

    const erro = await naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'pago')).catch(
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(SemSaldoError);
    expect((erro as SemSaldoError).variacaoIds).toEqual([v]);
    expect(await saldo(A, v)).toEqual({ disponivel: 1, reservado: 4 });
    expect((await pedidoSobRls(A, pedido.id))?.status).toBe('expirado');
  });

  it('liberar ou baixar reserva já encerrada não faz nada', async () => {
    const { v, pedido } = await pedidoReservado();
    const [reserva] = await naLojaTx(A, (tx) => estoque.reservasDoPedido(tx, A, pedido.id));
    expect(await naLojaTx(A, (tx) => estoque.liberar(tx, reserva!.id))).toBe(true);
    expect(await naLojaTx(A, (tx) => estoque.baixar(tx, reserva!.id))).toBe(false);
    expect(await naLojaTx(A, (tx) => estoque.liberar(tx, reserva!.id))).toBe(false);
    expect(await saldo(A, v)).toEqual({ disponivel: 5, reservado: 0 });
  });

  it('pago com reserva já liberada fora da transição é recusado e nada muda', async () => {
    const { v, pedido } = await pedidoReservado();
    const [reserva] = await naLojaTx(A, (tx) => estoque.reservasDoPedido(tx, A, pedido.id));
    await naLojaTx(A, (tx) => estoque.liberar(tx, reserva!.id));
    await expect(
      naLojaTx(A, (tx) => servico.transicionar(tx, A, pedido.id, 'pago')),
    ).rejects.toBeInstanceOf(ReservasInconsistentesError);
    expect((await pedidoSobRls(A, pedido.id))?.status).toBe('aguardando_pagamento');
    expect(await saldo(A, v)).toEqual({ disponivel: 5, reservado: 0 });
  });
});

describe('pedidos: isolamento entre lojas', () => {
  it('a loja B não vê nem altera o pedido, os itens, as reservas e a numeração da A', async () => {
    const v = await variacaoComSaldo(A, 5);
    const pedido = await naLojaTx(A, (tx) =>
      servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade: 1 }])),
    );

    expect(await pedidoSobRls(B, pedido.id)).toBeNull();
    expect(
      await naLojaTx(B, (tx) => servico.transicionar(tx, B, pedido.id, 'cancelado')),
    ).toBeNull();
    expect(await naLojaTx(B, (tx) => estoque.reservasDoPedido(tx, B, pedido.id))).toEqual([]);
    // Defesa em profundidade: no contexto da A, a loja trocada no parâmetro também não acha nada.
    expect(await naLojaTx(A, (tx) => estoque.reservasDoPedido(tx, B, pedido.id))).toEqual([]);
    expect(await naLojaTx(A, (tx) => estoque.reservar(tx, B, v, 1, pedido.id))).toBe(false);
    expect(await naLojaTx(A, (tx) => estoque.semSaldo(tx, B, v))).toBe(true);
    expect(await saldo(A, v)).toEqual({ disponivel: 4, reservado: 1 });

    const afetadas = await naLoja(poolApp, B, async (c) => ({
      pedidos: (await c.query("update pedidos set status = 'cancelado' where id = $1", [pedido.id]))
        .rowCount,
      reservas: (
        await c.query("update reservas_estoque set status = 'liberada' where pedido_id = $1", [
          pedido.id,
        ])
      ).rowCount,
      itens: (await c.query('select 1 from pedido_itens where pedido_id = $1', [pedido.id]))
        .rowCount,
      numeracao: (await c.query('select 1 from pedidos_numeracao where tenant_id = $1', [A]))
        .rowCount,
    }));
    expect(afetadas).toEqual({ pedidos: 0, reservas: 0, itens: 0, numeracao: 0 });
    expect((await pedidoSobRls(A, pedido.id))?.status).toBe('aguardando_pagamento');
  });

  it('a loja B não grava em tabela de pedidos com tenant_id da A, nem aponta para pedido da A', async () => {
    const v = await variacaoComSaldo(A, 5);
    const pedido = await naLojaTx(A, (tx) =>
      servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade: 1 }])),
    );
    const vb = await variacaoComSaldo(B, 5);
    const tentativas: Record<string, [string, unknown[]]> = {
      webhook_da_a: [
        "insert into webhooks_recebidos (tenant_id, provedor, evento_externo_id, corpo) values ($1, 'falso', 'x', '{}')",
        [A],
      ],
      numeracao_da_a: [
        'insert into pedidos_numeracao (tenant_id, ultimo_numero) values ($1, 99)',
        [A],
      ],
      pagamento_da_a: [
        `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, metodo, valor_centavos)
         values ($1, $2, 'falso', gen_random_uuid(), 'pix', 100)`,
        [A, pedido.id],
      ],
    };
    for (const [nome, [sql, params]] of Object.entries(tentativas)) {
      expect(await codigoDoErro(naLoja(poolApp, B, (c) => c.query(sql, params))), nome).toBe(
        SEM_PERMISSAO,
      );
    }
    // FK composta: a B não consegue pendurar reserva ou pagamento num pedido da A (23503).
    expect(
      await codigoDoErro(
        naLoja(poolApp, B, (c) =>
          c.query(
            `insert into reservas_estoque (tenant_id, pedido_id, variacao_id, quantidade, expira_em)
             values ($1, $2, $3, 1, now())`,
            [B, pedido.id, vb],
          ),
        ),
      ),
    ).toBe('23503');
    // Item da B apontando para variação da A (FK composta com a loja).
    const pedidoB = await naLojaTx(B, (tx) =>
      servico.criar(tx, novoPedido(B, [{ variacaoId: vb, quantidade: 1 }])),
    );
    expect(
      await codigoDoErro(
        naLoja(poolApp, B, (c) =>
          c.query(
            `insert into pedido_itens (tenant_id, pedido_id, variacao_id, produto_nome,
               variacao_descricao, preco_unitario_centavos, quantidade, total_centavos)
             values ($1, $2, $3, 'x', '', 100, 1, 100)`,
            [B, pedidoB.id, v],
          ),
        ),
      ),
    ).toBe('23503');
  });

  it('com linhas da A nas 6 tabelas, B e sem loja não veem nada; a B não grava como A', async () => {
    const v = await variacaoComSaldo(A, 5);
    const pedido = await naLojaTx(A, (tx) =>
      servico.criar(tx, novoPedido(A, [{ variacaoId: v, quantidade: 1 }])),
    );
    await naLoja(poolApp, A, (c) =>
      c.query(
        "insert into webhooks_recebidos (tenant_id, provedor, evento_externo_id, corpo) values ($1, 'falso', $2, '{}')",
        [A, randomUUID()],
      ),
    );
    await naLoja(poolApp, A, (c) =>
      c.query(
        `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, metodo, valor_centavos)
         values ($1, $2, 'falso', gen_random_uuid(), 'pix', 100)`,
        [A, pedido.id],
      ),
    );

    const tabelas = [
      'pedidos',
      'pedido_itens',
      'pedidos_numeracao',
      'reservas_estoque',
      'pagamentos',
      'webhooks_recebidos',
    ];
    const contar = (tenantId: string | null) =>
      naLoja(poolApp, tenantId, async (c) => {
        const contagens: number[] = [];
        for (const t of tabelas) {
          const sql = `select count(*)::int as n from ${t} where tenant_id = $1`;
          contagens.push((await c.query<{ n: number }>(sql, [A])).rows[0]!.n);
        }
        return contagens;
      });
    expect((await contar(A)).every((n) => n > 0)).toBe(true);
    expect(await contar(B)).toEqual(tabelas.map(() => 0));
    expect(await contar(null)).toEqual(tabelas.map(() => 0));

    const comoB: Record<string, [string, unknown[]]> = {
      pedidos: [
        `insert into pedidos select (jsonb_populate_record(null::pedidos,
           jsonb_build_object('tenant_id', $1::uuid))).*`,
        [A],
      ],
      pedido_itens: [
        `insert into pedido_itens (tenant_id, pedido_id, variacao_id, produto_nome,
           variacao_descricao, preco_unitario_centavos, quantidade, total_centavos)
         values ($1, $2, $3, 'x', '', 100, 1, 100)`,
        [A, pedido.id, v],
      ],
      reservas_estoque: [
        `insert into reservas_estoque (tenant_id, pedido_id, variacao_id, quantidade, expira_em)
         values ($1, $2, $3, 1, now())`,
        [A, pedido.id, v],
      ],
    };
    for (const [nome, [sql, params]] of Object.entries(comoB)) {
      expect(await codigoDoErro(naLoja(poolApp, B, (c) => c.query(sql, params))), nome).toBe(
        SEM_PERMISSAO,
      );
    }
  });
});

/** Status do pedido lido só pelo id, sob a RLS da loja da transação (null se ela não o vê). */
async function pedidoSobRls(tenantId: string, pedidoId: string) {
  return naLojaTx(tenantId, async (tx) => {
    const [linha] = await tx
      .select({ status: pedidos.status })
      .from(pedidos)
      .where(eq(pedidos.id, pedidoId));
    return linha ?? null;
  });
}
