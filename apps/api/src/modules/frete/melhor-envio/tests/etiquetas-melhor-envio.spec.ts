import { describe, expect, it, vi } from 'vitest';
import { type DadosEtiqueta, ErroProvedorFrete } from '../../provedor-frete.js';
import { ClienteMelhorEnvio } from '../cliente-melhor-envio.js';
import { ProvedorFreteMelhorEnvio } from '../provedor-frete-melhor-envio.js';

const CHAVE = '35261200000000000000005500100000000110000006';
const ID = '34105e98-bb32-4e85-8b0f-8bd2c888eb31';

const endereco = {
  cep: '01310100',
  logradouro: 'Av. Paulista',
  numero: '1000',
  bairro: 'Bela Vista',
  cidade: 'São Paulo',
  uf: 'SP' as const,
};

const DADOS: DadosEtiqueta = {
  servicoId: '1',
  remetente: {
    nome: 'Loja',
    documento: '11222333000181',
    telefone: '11987654321',
    email: 'envio@loja.exemplo',
    endereco,
    inscricaoEstadual: '123456789',
  },
  destinatario: {
    nome: 'Ana Souza',
    documento: '52998224725',
    telefone: '21987654321',
    email: 'ana@exemplo.com',
    endereco: {
      ...endereco,
      cep: '20040002',
      complemento: 'Ap 2',
      cidade: 'Rio',
      uf: 'RJ' as const,
    },
  },
  volume: {
    alturaCm: 4,
    larguraCm: 28,
    comprimentoCm: 35,
    pesoKg: 0.45,
    valorDeclaradoCentavos: 10_000,
    produtos: [{ id: 'v1', quantidade: 2 }],
  },
  produtos: [{ nome: 'Camiseta P', quantidade: 2, precoUnitarioCentavos: 5000 }],
  documento: { tipo: 'declaracao' },
  marcador: 'loja:envio:0',
};

function montar(...respostas: { status?: number; corpo: unknown }[]) {
  const logs: string[] = [];
  const log = {
    warn: (dados: unknown, mensagem: string) => logs.push(JSON.stringify([dados, mensagem])),
  };
  let i = 0;
  const busca = vi.fn<typeof fetch>(() => {
    const r = respostas[Math.min(i++, respostas.length - 1)]!;
    return Promise.resolve(new Response(JSON.stringify(r.corpo), { status: r.status ?? 200 }));
  });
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
  const corpo = (n = 0) =>
    JSON.parse(busca.mock.calls[n]![1]!.body as string) as Record<string, Record<string, unknown>>;
  return { etiquetas: provedor.etiquetas, busca, logs, corpo };
}

describe('EtiquetasMelhorEnvio.colocarNoCarrinho', () => {
  it('declaração: sem invoice nem inscrição estadual, non_commercial, um volume e a tag', async () => {
    const { etiquetas, corpo, busca } = montar({ corpo: { id: ID } });
    expect(await etiquetas.colocarNoCarrinho(DADOS)).toBe(ID);
    expect(busca.mock.calls[0]![0]).toBe('https://provedor.exemplo/api/v2/me/cart');
    const enviado = corpo();
    expect(enviado.service).toBe(1);
    expect(enviado.from).toMatchObject({
      company_document: '11222333000181',
      postal_code: '01310100',
    });
    expect(enviado.from).not.toHaveProperty('state_register');
    expect(enviado.from).not.toHaveProperty('document');
    expect(enviado.to).toMatchObject({
      document: '52998224725',
      complement: 'Ap 2',
      state_abbr: 'RJ',
    });
    expect(enviado.products).toEqual([{ name: 'Camiseta P', quantity: 2, unitary_value: 50 }]);
    expect(enviado.volumes).toEqual([{ height: 4, width: 28, length: 35, weight: 0.45 }]);
    expect(enviado.options).toEqual({
      insurance_value: 100,
      receipt: false,
      own_hand: false,
      reverse: false,
      non_commercial: true,
      platform: 'ecommerce-plataforma',
      tags: [{ tag: 'loja:envio:0', url: null }],
    });
  });

  it('NF-e: chave em invoice.key e a inscrição estadual do CNPJ', async () => {
    const { etiquetas, corpo } = montar({ corpo: { id: 77 } });
    expect(
      await etiquetas.colocarNoCarrinho({ ...DADOS, documento: { tipo: 'nfe', chave: CHAVE } }),
    ).toBe('77');
    expect(corpo().options).toMatchObject({ non_commercial: false, invoice: { key: CHAVE } });
    expect(corpo().from!.state_register).toBe('123456789');
  });

  it('serviço que não é número não chama o provedor; id fora do formato é recusado', async () => {
    const { etiquetas, busca } = montar({ corpo: { id: 'a/b' } });
    await expect(etiquetas.colocarNoCarrinho({ ...DADOS, servicoId: 'x' })).rejects.toMatchObject({
      codigo: 'servico_invalido',
    });
    expect(busca).not.toHaveBeenCalled();
    await expect(etiquetas.colocarNoCarrinho(DADOS)).rejects.toMatchObject({
      codigo: 'resposta_invalida',
    });
  });
});

describe('EtiquetasMelhorEnvio: consulta, compra, geração, impressão e cancelamento', () => {
  it('a consulta lê as datas e o status; dado pessoal da resposta não sai', async () => {
    const { etiquetas, busca } = montar({
      corpo: {
        id: ID,
        status: 'released',
        paid_at: '2022-03-29 20:43:37',
        generated_at: '2022-03-29 20:43:50',
        posted_at: null,
        canceled_at: null,
        tracking: 'ME220021P96BR',
        protocol: 'ORD-20220395517',
        to: { name: 'Ana', document: '52998224725' },
      },
    });
    expect(await etiquetas.consultar(ID)).toEqual({
      pago: true,
      gerado: true,
      cancelado: false,
      postado: false,
      entregue: false,
      naoEntregue: false,
      rastreio: 'ME220021P96BR',
      protocolo: 'ORD-20220395517',
    });
    expect(busca.mock.calls[0]![0]).toBe(`https://provedor.exemplo/api/v2/me/orders/${ID}`);
    expect(busca.mock.calls[0]![1]!.method).toBe('GET');
    expect(busca.mock.calls[0]![1]!.body).toBeUndefined();
  });

  it('entrega: delivered_at e o status; sem o código da transportadora, o do Melhor Envio', async () => {
    const { etiquetas } = montar(
      { corpo: { status: 'posted', tracking: null, self_tracking: 'ME1BR' } },
      { corpo: { status: 'undelivered', tracking: 'AA1BR', self_tracking: 'ME1BR' } },
      { corpo: { status: 'posted', delivered_at: '2026-12-21 10:00:00' } },
      { corpo: { status: 'paused', posted_at: null, tracking: 'a b' } },
    );
    expect(await etiquetas.consultar(ID)).toMatchObject({
      postado: true,
      entregue: false,
      naoEntregue: false,
      rastreio: 'ME1BR',
    });
    expect(await etiquetas.consultar(ID)).toMatchObject({
      postado: true,
      naoEntregue: true,
      rastreio: 'AA1BR',
    });
    expect(await etiquetas.consultar(ID)).toMatchObject({ postado: true, entregue: true });
    expect(await etiquetas.consultar(ID)).toMatchObject({
      pago: false,
      postado: false,
      cancelado: false,
      rastreio: null,
    });
  });

  it('pendente no carrinho: nada pago', async () => {
    const { etiquetas } = montar({ corpo: { status: 'pending', tracking: null } });
    expect(await etiquetas.consultar(ID)).toMatchObject({ pago: false, gerado: false });
  });

  it('compra recusada por saldo vira saldo_insuficiente, sem o texto do provedor; outro 422 é recusa', async () => {
    const { etiquetas, logs } = montar(
      { status: 422, corpo: { message: 'Saldo insuficiente para Ana Souza' } },
      { status: 422, corpo: { message: 'Outra coisa' } },
    );
    const erro = await etiquetas.comprar(ID).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroProvedorFrete);
    expect(erro).toMatchObject({ codigo: 'saldo_insuficiente', repetivel: false });
    expect(JSON.stringify([erro, (erro as Error).message, logs])).not.toContain('Ana');
    await expect(etiquetas.comprar(ID)).rejects.toMatchObject({ codigo: 'requisicao_recusada' });
  });

  it('geração e compra levam só o id; 5xx e 429 são repetíveis', async () => {
    const { etiquetas, corpo } = montar(
      { corpo: {} },
      { status: 502, corpo: {} },
      { status: 429, corpo: {} },
    );
    await etiquetas.gerar(ID);
    expect(corpo()).toEqual({ orders: [ID] });
    await expect(etiquetas.comprar(ID)).rejects.toMatchObject({ repetivel: true });
    await expect(etiquetas.gerar(ID)).rejects.toMatchObject({ codigo: 'limite_provedor' });
  });

  it('impressão só do host do ambiente', async () => {
    const { etiquetas, corpo } = montar(
      { corpo: { url: 'https://provedor.exemplo/imprimir/abc' } },
      { corpo: { url: 'https://outro.exemplo/imprimir/abc' } },
    );
    expect(await etiquetas.urlImpressao([ID])).toBe('https://provedor.exemplo/imprimir/abc');
    expect(corpo()).toEqual({ mode: 'private', orders: [ID] });
    await expect(etiquetas.urlImpressao([ID])).rejects.toMatchObject({
      codigo: 'resposta_invalida',
    });
  });

  it('cancelamento: o retorno pelo id; 422 é cancelamento_recusado', async () => {
    const { etiquetas, corpo } = montar(
      { corpo: { [ID]: { canceled: true } } },
      { corpo: { [ID]: { canceled: false } } },
      { status: 422, corpo: { error: { message: 'Não foi possível' } } },
    );
    expect(await etiquetas.cancelar(ID)).toBe(true);
    expect(corpo().order).toMatchObject({ id: ID, reason_id: '2' });
    expect(await etiquetas.cancelar(ID)).toBe(false);
    await expect(etiquetas.cancelar(ID)).rejects.toMatchObject({
      codigo: 'cancelamento_recusado',
      repetivel: false,
    });
  });
});
