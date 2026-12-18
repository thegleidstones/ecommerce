import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AsaasFalso } from '../../../../../test/apoio/asaas-falso.js';
import { ClienteAsaas } from '../cliente-asaas.js';
import {
  diaAsaas,
  LIMITE_PAGINA_ASAAS,
  ProvedorPagamentoAsaas,
} from '../provedor-pagamento-asaas.js';

/* Listagem de cobranças para a conciliação diária (etapa 5, fatia 6a). */

const LOJA = '11111111-1111-4111-8111-111111111111';
const HOSTS_FATURA: ReadonlySet<string> = new Set(['sandbox.asaas.com']);

let asaas: AsaasFalso;

beforeAll(async () => {
  asaas = await AsaasFalso.iniciar();
});
afterAll(() => asaas?.fechar());
afterEach(() => asaas.limparAlavancas());

function provedor(chaveApi: string) {
  const cliente = new ClienteAsaas({
    urlBase: asaas.url,
    chaveApi,
    timeoutMs: 2_000,
    versao: '1.2.3',
    log: { warn: () => undefined },
  });
  return new ProvedorPagamentoAsaas(
    LOJA,
    cliente,
    { url: null, token: 'x'.repeat(40) },
    HOSTS_FATURA,
  );
}

const ontem = new Date(Date.now() - 86_400_000);

describe('ProvedorPagamentoAsaas.listarCobrancas', () => {
  it('pede por dia de criação (fuso de Brasília), offset e limite, e normaliza como a consulta', async () => {
    const chave = asaas.novaConta();
    const referencia = randomUUID();
    const id = asaas.cobrancaDireta(chave, {
      externalReference: referencia,
      value: 79.9,
      status: 'RECEIVED',
    });
    const pagina = await provedor(chave).listarCobrancas({
      criadasDesde: ontem,
      offset: 0,
      limite: 100,
    });
    expect(pagina).toEqual({
      cobrancas: [
        {
          idExterno: id,
          status: 'pago',
          valorCentavos: 7990,
          tenantId: LOJA,
          chaveIdempotencia: referencia,
          estornoEmAndamento: false,
        },
      ],
      temMais: false,
    });
    const pedido = asaas.requisicoes.at(-1)!;
    expect(pedido).toMatchObject({ metodo: 'GET', caminho: '/v3/payments' });
    expect(pedido.consulta).toEqual({
      'dateCreated[ge]': diaAsaas(ontem),
      offset: '0',
      limit: '100',
    });
  });

  it('descarta cobrança sem referência UUID (criada à mão no Asaas)', async () => {
    const chave = asaas.novaConta();
    asaas.cobrancaDireta(chave, { value: 10, externalReference: null });
    asaas.cobrancaDireta(chave, { value: 10, externalReference: 'pedido-123' });
    const nossa = asaas.cobrancaDireta(chave, { value: 10, externalReference: randomUUID() });
    const { cobrancas } = await provedor(chave).listarCobrancas({
      criadasDesde: ontem,
      offset: 0,
      limite: 100,
    });
    expect(cobrancas.map((c) => c.idExterno)).toEqual([nossa]);
  });

  it('pagina com hasMore e limita a 100 por página', async () => {
    const chave = asaas.novaConta();
    for (let i = 0; i < 5; i++) {
      asaas.cobrancaDireta(chave, { value: 10 + i, externalReference: randomUUID() });
    }
    const p = provedor(chave);
    const primeira = await p.listarCobrancas({ criadasDesde: ontem, offset: 0, limite: 2 });
    const ultima = await p.listarCobrancas({ criadasDesde: ontem, offset: 4, limite: 2 });
    expect([primeira.cobrancas.length, primeira.temMais]).toEqual([2, true]);
    expect([ultima.cobrancas.length, ultima.temMais]).toEqual([1, false]);
    await p.listarCobrancas({ criadasDesde: ontem, offset: -5, limite: 1_000 });
    expect(asaas.requisicoes.at(-1)!.consulta).toMatchObject({
      offset: '0',
      limit: String(LIMITE_PAGINA_ASAAS),
    });
  });

  it('fora da janela, apagadas e de outra conta não aparecem', async () => {
    const chave = asaas.novaConta();
    const outra = asaas.novaConta();
    const antiga = asaas.cobrancaDireta(chave, { value: 10, externalReference: randomUUID() });
    asaas.mudarDataCriacao(chave, antiga, '2020-01-01');
    const apagada = asaas.cobrancaDireta(chave, { value: 10, externalReference: randomUUID() });
    asaas.apagar(chave, apagada);
    asaas.cobrancaDireta(outra, { value: 10, externalReference: randomUUID() });
    const { cobrancas } = await provedor(chave).listarCobrancas({
      criadasDesde: ontem,
      offset: 0,
      limite: 100,
    });
    expect(cobrancas).toEqual([]);
  });

  it('chargeback aparece como contestado; erro do Asaas sobe normalizado', async () => {
    const chave = asaas.novaConta();
    const id = asaas.cobrancaDireta(chave, {
      value: 10,
      externalReference: randomUUID(),
      status: 'RECEIVED',
    });
    asaas.contestar(chave, id);
    const p = provedor(chave);
    const { cobrancas } = await p.listarCobrancas({ criadasDesde: ontem, offset: 0, limite: 10 });
    expect(cobrancas[0]?.status).toBe('contestado');
    asaas.falhar(503);
    await expect(
      p.listarCobrancas({ criadasDesde: ontem, offset: 0, limite: 10 }),
    ).rejects.toMatchObject({ codigo: 'provedor_indisponivel', repetivel: true });
  });

  it('diaAsaas usa o fuso de Brasília', () => {
    expect(diaAsaas(new Date('2026-12-18T02:00:00Z'))).toBe('2026-12-17');
    expect(diaAsaas(new Date('2026-12-18T03:00:00Z'))).toBe('2026-12-18');
  });
});
