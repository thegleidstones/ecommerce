import { describe, expect, it, vi } from 'vitest';
import { ErroProvedorFrete, type ItemCotacao } from '../../provedor-frete.js';
import { ClienteMelhorEnvio } from '../cliente-melhor-envio.js';
import { ProvedorFreteMelhorEnvio } from '../provedor-frete-melhor-envio.js';

const ITEM: ItemCotacao = {
  variacaoId: 'a7f8b8a0-1111-4222-8333-444455556666',
  quantidade: 3,
  pesoG: 1250,
  alturaMm: 41,
  larguraMm: 280,
  comprimentoMm: 350,
  precoUnitarioCentavos: 8990,
};

function montar(resposta: unknown) {
  const logs: string[] = [];
  const log = {
    warn: (dados: unknown, mensagem: string) => logs.push(JSON.stringify([dados, mensagem])),
  };
  const busca = vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(JSON.stringify(resposta), { status: 200 })),
  );
  const cliente = new ClienteMelhorEnvio({
    urlBase: 'https://provedor.exemplo',
    contato: 'contato@plataforma.exemplo',
    versao: '1',
    timeoutMs: 1000,
    log,
    fetch: busca,
  });
  const provedor = new ProvedorFreteMelhorEnvio(
    cliente,
    { accessToken: 'acesso', refreshToken: 'renovacao' },
    log,
  );
  return { provedor, busca, logs };
}

const pedido = (itens: ItemCotacao[] = [ITEM]) => ({
  origemCep: '01310100',
  destinoCep: '20040002',
  itens,
});

const servico = (extra: Record<string, unknown>) => ({
  id: 1,
  name: 'PAC',
  custom_price: '37.79',
  custom_delivery_time: 6,
  company: { id: 1, name: 'Correios' },
  ...extra,
});

describe('ProvedorFreteMelhorEnvio.cotar', () => {
  it('mm para cm arredondando para cima, g para kg, seguro unitário em reais', async () => {
    const { provedor, busca } = montar([]);
    await provedor.cotar(pedido());
    const init = busca.mock.calls[0]![1]!;
    expect(JSON.parse(init.body as string)).toEqual({
      from: { postal_code: '01310100' },
      to: { postal_code: '20040002' },
      products: [
        {
          id: ITEM.variacaoId,
          width: 28,
          height: 5,
          length: 35,
          weight: 1.25,
          insurance_value: 89.9,
          quantity: 3,
        },
      ],
    });
  });

  it('preço em texto ou número vira centavos sem erro de arredondamento', async () => {
    const { provedor } = montar([
      servico({ id: 1, custom_price: '37.79' }),
      servico({ id: 2, custom_price: 0.29 }),
      servico({ id: 3, custom_price: '10' }),
      servico({ id: 4, custom_price: '10.5' }),
    ]);
    const opcoes = await provedor.cotar(pedido());
    expect(opcoes.map((o) => [o.id, o.valorCentavos])).toEqual([
      ['1', 3779],
      ['2', 29],
      ['3', 1000],
      ['4', 1050],
    ]);
  });

  it('descarta serviços com erro ou fora do formato; o log leva só os campos', async () => {
    const { provedor, logs } = montar([
      servico({ id: 1 }),
      servico({ id: 2, error: 'Não atende.' }),
      { id: 3, name: 'Sem preço', error: 'Serviço indisponível' },
      servico({ id: 4, custom_price: '12,50' }),
      servico({ id: 6, custom_price: '100000.01' }),
      servico({ id: 5, custom_delivery_time: -1 }),
      'lixo',
    ]);
    const opcoes = await provedor.cotar(pedido());
    expect(opcoes.map((o) => o.id)).toEqual(['1']);
    expect(opcoes[0]).toMatchObject({ nome: 'PAC', transportadora: 'Correios', prazoDias: 6 });
    expect(logs).toHaveLength(4);
    expect(logs.join()).not.toContain('12,50');
  });

  it('volumes: medidas, peso e seguro em texto; sem pacotes, lista vazia', async () => {
    const { provedor } = montar([
      servico({
        id: 1,
        packages: [
          {
            dimensions: { height: 5, width: 28, length: 35 },
            weight: '3.75',
            insurance_value: '269.70',
            products: [
              { id: ITEM.variacaoId, quantity: 3 },
              { id: 'de-outra-coisa', quantity: 1 },
            ],
          },
        ],
      }),
      servico({ id: 2, company: undefined }),
    ]);
    const [com, sem] = await provedor.cotar(pedido());
    expect(com!.volumes).toEqual([
      {
        alturaCm: 5,
        larguraCm: 28,
        comprimentoCm: 35,
        pesoKg: 3.75,
        valorDeclaradoCentavos: 26970,
        produtos: [{ id: ITEM.variacaoId, quantidade: 3 }],
      },
    ]);
    expect(sem).toMatchObject({ volumes: [], transportadora: null });
  });

  it('sem origem ou com item sem medida: falha da loja, sem chamar o provedor', async () => {
    const { provedor, busca } = montar([]);
    for (const [entrada, codigo] of [
      [{ ...pedido(), origemCep: null }, 'remetente_incompleto'],
      [pedido([{ ...ITEM, pesoG: null }]), 'medidas_incompletas'],
    ] as const) {
      const erro = await provedor.cotar(entrada).catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroProvedorFrete);
      expect(erro).toMatchObject({ codigo, repetivel: false });
    }
    expect(busca).not.toHaveBeenCalled();
  });
});
