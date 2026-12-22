import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  listaPedidosPainelRespostaSchema,
  pedidoDetalhePainelSchema,
  type PapelLojista,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  emailsPedido,
  pagamentos,
  pedidoItens,
  pedidos,
  produtos,
  variacoes,
} from '../../src/infra/banco/schema/index.js';
import { executarTransacao, type Transacao } from '../../src/infra/banco/transacao.js';
import { comoLojista, criarApp, ORIGEM_PAINEL } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';

// Pedidos no painel (etapa 4c, fatia 1; decisão 0007). Loja própria do arquivo: as contagens não
// dependem dos pedidos que outros arquivos criam na Aurora.
const CPF = '52998224725';
const PIX = 'PIX-COPIA-COLA-SEGREDO-DO-TESTE';
const ID_EXTERNO = `ext-${randomUUID()}`;

let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let loja: string;
const membros = {} as Record<PapelLojista, string>;
let intruso: string;
/** Pedidos criados, na ordem de criação (o mais antigo primeiro). */
const criados: { id: string; numero: number; status: string }[] = [];

const naLojaTx = <T>(fn: (tx: Transacao) => Promise<T>) => executarTransacao(poolApp, loja, fn);

async function novoUsuario(nome: string): Promise<string> {
  const id = randomUUID();
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    id,
    nome,
    `${id}@teste.local`,
  ]);
  return id;
}

/** Pedido gravado direto (a leitura não depende de reservas), com a data de criação escolhida. */
async function pedido(
  numero: number,
  status: 'aguardando_pagamento' | 'pago' | 'expirado',
  criadoEm: Date,
  variacaoId: string,
  quantidade = 1,
): Promise<string> {
  return naLojaTx(async (tx) => {
    const subtotal = 5000 * quantidade;
    const [linha] = await tx
      .insert(pedidos)
      .values({
        tenantId: loja,
        numero,
        status,
        metodoPagamento: 'pix',
        subtotalCentavos: subtotal,
        freteCentavos: 1500,
        totalCentavos: subtotal + 1500,
        clienteEmail: 'ana@exemplo.com',
        clienteNome: `Cliente ${numero}`,
        clienteCpf: CPF,
        clienteTelefone: '11987654321',
        enderecoEntrega: {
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
        expiraEm: new Date(criadoEm.getTime() + 30 * 60_000),
        pagoEm: status === 'pago' ? criadoEm : null,
        encerradoEm: status === 'expirado' ? criadoEm : null,
        createdAt: criadoEm,
      })
      .returning({ id: pedidos.id });
    await tx.insert(pedidoItens).values({
      tenantId: loja,
      pedidoId: linha!.id,
      variacaoId,
      produtoNome: 'Camiseta',
      variacaoDescricao: 'Azul / M',
      sku: 'CAM-AZ-M',
      precoUnitarioCentavos: 5000,
      quantidade,
      totalCentavos: subtotal,
    });
    criados.push({ id: linha!.id, numero, status });
    return linha!.id;
  });
}

function listar(consulta: string, papel: PapelLojista = 'dono') {
  return app.inject({
    method: 'GET',
    url: `/painel/pedidos${consulta}`,
    headers: comoLojista(membros[papel], loja),
  });
}

beforeAll(async () => {
  app = await criarApp();
  const { urlApp, urlPlataforma } = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: urlApp, max: 4 });
  poolPlataforma = new pg.Pool({ connectionString: urlPlataforma, max: 2 });

  const sufixo = randomUUID().slice(0, 8);
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja pedidos', $1, '11222333000181', 'ativa') returning id`,
    [`pedidos-${sufixo}`],
  );
  loja = rows[0]!.id;
  for (const papel of ['dono', 'gerente', 'operador', 'somente_leitura'] as const) {
    membros[papel] = await novoUsuario(`Membro ${papel}`);
    await naLoja(poolPlataforma, loja, (c) =>
      c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
        loja,
        membros[papel],
        papel,
      ]),
    );
  }
  intruso = await novoUsuario('Intruso');

  const variacaoId = await naLojaTx(async (tx) => {
    const [produto] = await tx
      .insert(produtos)
      .values({ tenantId: loja, nome: 'Camiseta', slug: `camiseta-${sufixo}` })
      .returning();
    const [variacao] = await tx
      .insert(variacoes)
      .values({
        tenantId: loja,
        produtoId: produto!.id,
        sku: 'CAM-AZ-M',
        assinatura: '',
        precoCentavos: 5000,
      })
      .returning();
    return variacao!.id;
  });

  // 30/11 23:30 em São Paulo (01/12 02:30 UTC), depois 01/12 e 02/12 ao meio-dia.
  await pedido(1, 'expirado', new Date('2026-12-01T02:30:00Z'), variacaoId);
  await pedido(2, 'pago', new Date('2026-12-01T15:00:00Z'), variacaoId, 2);
  await pedido(3, 'aguardando_pagamento', new Date('2026-12-02T15:00:00Z'), variacaoId, 3);
  await naLojaTx((tx) =>
    tx.insert(pagamentos).values({
      tenantId: loja,
      pedidoId: criados[1]!.id,
      provedor: 'falso',
      chaveIdempotencia: randomUUID(),
      idExterno: ID_EXTERNO,
      metodo: 'pix',
      valorCentavos: 11500,
      status: 'aprovado',
      pixCopiaCola: PIX,
      expiraEm: new Date('2026-12-01T15:30:00Z'),
    }),
  );
});

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
});

describe('painel: lista de pedidos', () => {
  it('lista do mais recente para o mais antigo, com a soma das quantidades', async () => {
    const resposta = await listar('');
    expect(resposta.statusCode).toBe(200);
    expect(resposta.headers['cache-control']).toBe('no-store');
    const corpo = listaPedidosPainelRespostaSchema.parse(resposta.json());
    expect(corpo.total).toBe(3);
    expect(corpo.itens.map((p) => p.numero)).toEqual([3, 2, 1]);
    expect(corpo.itens.map((p) => p.quantidadeItens)).toEqual([3, 2, 1]);
    expect(corpo.itens[1]).toMatchObject({
      status: 'pago',
      totalCentavos: 11500,
      clienteNome: 'Cliente 2',
      pagoEm: '2026-12-01T15:00:00.000Z',
    });
  });

  it('pagina mantendo o total', async () => {
    const corpo = listaPedidosPainelRespostaSchema.parse(
      (await listar('?porPagina=2&pagina=2')).json(),
    );
    expect(corpo).toMatchObject({ total: 3, pagina: 2, porPagina: 2 });
    expect(corpo.itens.map((p) => p.numero)).toEqual([1]);
  });

  it('filtra por status e por número', async () => {
    const porStatus = listaPedidosPainelRespostaSchema.parse((await listar('?status=pago')).json());
    expect(porStatus.itens.map((p) => p.numero)).toEqual([2]);
    const porNumero = listaPedidosPainelRespostaSchema.parse((await listar('?numero=3')).json());
    expect(porNumero.itens.map((p) => p.numero)).toEqual([3]);
  });

  it('filtra por período em dias inteiros no fuso de São Paulo', async () => {
    const numeros = async (consulta: string) =>
      listaPedidosPainelRespostaSchema
        .parse((await listar(consulta)).json())
        .itens.map((p) => p.numero);
    expect(await numeros('?de=2026-12-01&ate=2026-12-01')).toEqual([2]);
    expect(await numeros('?ate=2026-11-30')).toEqual([1]);
    expect(await numeros('?de=2026-12-02')).toEqual([3]);
  });

  it('consulta inválida responde 400', async () => {
    for (const consulta of [
      '?status=enviado',
      '?numero=0',
      '?de=ontem',
      '?de=2026-12-02&ate=2026-12-01',
    ]) {
      expect((await listar(consulta)).statusCode, consulta).toBe(400);
    }
  });
});

describe('painel: detalhe do pedido', () => {
  it('traz itens, cobranças, cliente com CPF mascarado e endereço', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/painel/pedidos/${criados[1]!.id}`,
      headers: comoLojista(membros.dono, loja),
    });
    expect(resposta.statusCode).toBe(200);
    expect(resposta.headers['cache-control']).toBe('no-store');
    const corpo = pedidoDetalhePainelSchema.parse(resposta.json());
    expect(corpo).toMatchObject({
      numero: 2,
      status: 'pago',
      subtotalCentavos: 10000,
      freteCentavos: 1500,
      totalCentavos: 11500,
      quantidadeItens: 2,
      cliente: {
        nome: 'Cliente 2',
        email: 'ana@exemplo.com',
        telefone: '11987654321',
        cpfMascarado: '***.982.247-**',
      },
      enderecoEntrega: { cep: '01310100', uf: 'SP' },
      encerradoEm: null,
      // Etiqueta (etapa 5, fatia 8d): nenhuma pedida; o frete falso não gera etiqueta.
      envio: null,
      podeGerirEnvio: false,
    });
    expect(corpo.itens).toEqual([
      expect.objectContaining({ produtoNome: 'Camiseta', quantidade: 2, totalCentavos: 10000 }),
    ]);
    expect(corpo.pagamentos).toEqual([
      expect.objectContaining({ status: 'aprovado', metodo: 'pix', valorCentavos: 11500 }),
    ]);
  });

  it('nunca devolve o CPF completo, o código Pix nem o id externo', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/painel/pedidos/${criados[1]!.id}`,
      headers: comoLojista(membros.dono, loja),
    });
    for (const proibido of [CPF, PIX, ID_EXTERNO, 'pixCopiaCola', 'idExterno', 'hashCorpo']) {
      expect(resposta.body).not.toContain(proibido);
    }
    expect((await listar('')).body).not.toContain(CPF);
  });

  it('diz o problema do e-mail do cliente: a reclamação primeiro, depois o aviso mais recente', async () => {
    const pedidoId = criados[1]!.id;
    const problema = async () => {
      const resposta = await app.inject({
        method: 'GET',
        url: `/painel/pedidos/${pedidoId}`,
        headers: comoLojista(membros.somente_leitura, loja),
      });
      return pedidoDetalhePainelSchema.parse(resposta.json()).cliente.emailProblema;
    };
    const gravar = (tipo: string, entrega: string | null, minutos: number) =>
      naLojaTx((tx) =>
        tx.insert(emailsPedido).values({
          tenantId: loja,
          pedidoId,
          tipo,
          entrega,
          entregaEm: entrega ? new Date(Date.UTC(2026, 11, 1, 12, minutos)) : null,
        }),
      );
    await gravar('pedido_recebido', null, 0);
    expect(await problema()).toBeNull();
    await gravar('pedido_pago', 'devolvido', 5);
    expect(await problema()).toBe('devolvido');
    await gravar('pedido_enviado', 'bloqueado', 10);
    expect(await problema()).toBe('bloqueado');
    await gravar('pedido_entregue', 'reclamado', 1);
    expect(await problema()).toBe('reclamado');
  });

  it('pedido inexistente responde 404; id inválido, 400', async () => {
    const inexistente = await app.inject({
      method: 'GET',
      url: `/painel/pedidos/${randomUUID()}`,
      headers: comoLojista(membros.dono, loja),
    });
    expect(inexistente.statusCode).toBe(404);
    const invalido = await app.inject({
      method: 'GET',
      url: '/painel/pedidos/nao-e-uuid',
      headers: comoLojista(membros.dono, loja),
    });
    expect(invalido.statusCode).toBe(400);
  });
});

describe('painel: acesso aos pedidos', () => {
  it('os 4 papéis leem a lista e o detalhe', async () => {
    for (const papel of ['dono', 'gerente', 'operador', 'somente_leitura'] as const) {
      expect((await listar('', papel)).statusCode, papel).toBe(200);
      const detalhe = await app.inject({
        method: 'GET',
        url: `/painel/pedidos/${criados[0]!.id}`,
        headers: comoLojista(membros[papel], loja),
      });
      expect(detalhe.statusCode, papel).toBe(200);
    }
  });

  it('sem sessão responde 401', async () => {
    for (const url of ['/painel/pedidos', `/painel/pedidos/${criados[0]!.id}`]) {
      const resposta = await app.inject({ method: 'GET', url, headers: { origin: ORIGEM_PAINEL } });
      expect(resposta.statusCode, url).toBe(401);
    }
  });

  it('sem vínculo com a loja responde 403, sem dado do pedido', async () => {
    for (const url of ['/painel/pedidos', `/painel/pedidos/${criados[0]!.id}`]) {
      const resposta = await app.inject({
        method: 'GET',
        url,
        headers: comoLojista(intruso, loja),
      });
      expect(resposta.statusCode, url).toBe(403);
      expect(resposta.body, url).not.toContain('Cliente');
    }
  });
});
