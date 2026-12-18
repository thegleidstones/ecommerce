import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AsaasFalso, eventoWebhook } from '../../../../../test/apoio/asaas-falso.js';
import { validarBrCode } from '../../br-code.js';
import { chaveCobranca } from '../../chave-cobranca.js';
import { ErroProvedorPagamento, type NovaCobranca } from '../../provedor-pagamento.js';
import { ClienteAsaas, TETO_RESPOSTA_ASAAS } from '../cliente-asaas.js';
import {
  EVENTOS_WEBHOOK_ASAAS,
  ProvedorPagamentoAsaas,
  urlFatura,
  type WebhookAsaas,
} from '../provedor-pagamento-asaas.js';

const LOJA = '11111111-1111-4111-8111-111111111111';
const CPF = '52998224725';
const NOME = 'Ana Souza Pereira';
const EMAIL = 'ana.souza@exemplo.com';
const TOKEN = 'tK9_x2'.repeat(7) + 'z';
const URL_WEBHOOK = `https://api.teste/webhooks/pagamentos/asaas/${LOJA}`;
const SEM_WEBHOOK: WebhookAsaas = { url: null, token: TOKEN };
const HOSTS_FATURA: ReadonlySet<string> = new Set(['sandbox.asaas.com', 'www.asaas.com']);

let asaas: AsaasFalso;
let logs: { dados: Record<string, unknown>; mensagem: string }[];

beforeAll(async () => {
  asaas = await AsaasFalso.iniciar();
});
afterAll(() => asaas?.fechar());
afterEach(() => asaas.limparAlavancas());

function provedor(chaveApi: string, timeoutMs = 2_000, webhook: WebhookAsaas = SEM_WEBHOOK) {
  logs = [];
  const cliente = new ClienteAsaas({
    urlBase: asaas.url,
    chaveApi,
    timeoutMs,
    versao: '1.2.3',
    log: { warn: (dados, mensagem) => logs.push({ dados, mensagem }) },
  });
  return new ProvedorPagamentoAsaas(LOJA, cliente, webhook, HOSTS_FATURA);
}

function novaCobranca(extra: Partial<NovaCobranca> = {}): NovaCobranca {
  return {
    chaveIdempotencia: chaveCobranca(randomUUID()),
    valorCentavos: 12990,
    metodo: 'pix',
    expiraEm: new Date('2026-12-18T01:30:00Z'),
    cliente: { nome: NOME, cpf: CPF, email: EMAIL },
    ...extra,
  };
}

/** Captura o erro e confere que nada pessoal nem da resposta do Asaas vazou. */
async function erroDe(promessa: Promise<unknown>): Promise<ErroProvedorPagamento> {
  const erro = await promessa.then(
    () => null,
    (e: unknown) => e,
  );
  expect(erro).toBeInstanceOf(ErroProvedorPagamento);
  const texto = JSON.stringify({
    mensagem: (erro as Error).message,
    causa: (erro as Error).cause ?? null,
    pilha: (erro as Error).stack,
    logs,
  });
  for (const pessoal of [CPF, NOME, EMAIL, 'Falha simulada', 'não pertence', '$aact_']) {
    expect(texto).not.toContain(pessoal);
  }
  expect((erro as Error).cause).toBeUndefined();
  return erro as ErroProvedorPagamento;
}

describe('ProvedorPagamentoAsaas: cobrança Pix', () => {
  it('cria cliente sem notificações e a cobrança Pix, com BR Code válido', async () => {
    const chave = asaas.novaConta();
    const dados = novaCobranca();
    const criada = await provedor(chave).criarCobranca(dados);
    expect(criada.status).toBe('pendente');
    expect(criada.idExterno).toMatch(/^pay_/);
    expect(validarBrCode(criada.pixCopiaCola!)).toBe(true);

    const conta = asaas.conta(chave);
    const [cliente] = [...conta.clientes.values()];
    expect(cliente).toMatchObject({
      name: NOME,
      cpfCnpj: CPF,
      // Sem notificações, o e-mail não serve ao Asaas: não vai (minimização, LGPD).
      email: null,
      notificationDisabled: true,
    });
    expect(conta.cobrancas.get(criada.idExterno)).toMatchObject({
      customer: cliente!.id,
      billingType: 'PIX',
      value: 129.9,
      // 01:30 UTC ainda é o dia 17 em São Paulo.
      dueDate: '2026-12-17',
      externalReference: dados.chaveIdempotencia,
    });
    // Descrição sem dado pessoal; User-Agent com a versão; chave só no cabeçalho.
    expect(conta.cobrancas.get(criada.idExterno)!.description).not.toMatch(/Ana|5299/);
    const minhas = asaas.requisicoes.filter((r) => r.chave === chave);
    expect(minhas.every((r) => r.userAgent === 'ecommerce-plataforma/1.2.3')).toBe(true);
  });

  it('repetir a mesma chave não cria segunda cobrança nem segundo cliente', async () => {
    const chave = asaas.novaConta();
    const dados = novaCobranca();
    const primeira = await provedor(chave).criarCobranca(dados);
    const segunda = await provedor(chave).criarCobranca(dados);
    expect(segunda.idExterno).toBe(primeira.idExterno);
    // Outro pedido do mesmo comprador reaproveita o cliente.
    await provedor(chave).criarCobranca(novaCobranca());
    const conta = asaas.conta(chave);
    expect(conta.cobrancas.size).toBe(2);
    expect(conta.clientes.size).toBe(1);
  });

  it('cliente com notificações ligadas (criado à mão) não é reaproveitado', async () => {
    const chave = asaas.novaConta();
    asaas.conta(chave).clientes.set('cus_manual', {
      id: 'cus_manual',
      name: NOME,
      cpfCnpj: CPF,
      email: EMAIL,
      notificationDisabled: false,
      deleted: false,
    });
    const { idExterno } = await provedor(chave).criarCobranca(novaCobranca());
    const conta = asaas.conta(chave);
    expect(conta.clientes.size).toBe(2);
    expect(conta.cobrancas.get(idExterno)!.customer).not.toBe('cus_manual');
  });

  it('cobrança apagada da mesma chave não é reaproveitada', async () => {
    const chave = asaas.novaConta();
    const dados = novaCobranca();
    const primeira = await provedor(chave).criarCobranca(dados);
    asaas.apagar(chave, primeira.idExterno);
    const segunda = await provedor(chave).criarCobranca(dados);
    expect(segunda.idExterno).not.toBe(primeira.idExterno);
  });

  it('mesma chave com outro valor: chave_reutilizada (não repetível)', async () => {
    const chave = asaas.novaConta();
    const dados = novaCobranca();
    await provedor(chave).criarCobranca(dados);
    const erro = await erroDe(provedor(chave).criarCobranca({ ...dados, valorCentavos: 100 }));
    expect(erro).toMatchObject({ codigo: 'chave_reutilizada', repetivel: false });
  });

  it('QR que não é BR Code válido: resposta_invalida repetível', async () => {
    const chave = asaas.novaConta();
    asaas.qrInvalido = true;
    const erro = await erroDe(provedor(chave).criarCobranca(novaCobranca()));
    expect(erro).toMatchObject({ codigo: 'resposta_invalida', repetivel: true });
  });

  it('valor ou chave inválidos são recusados antes de chamar o Asaas', async () => {
    const chave = asaas.novaConta();
    const antes = asaas.requisicoes.length;
    expect(
      await erroDe(provedor(chave).criarCobranca(novaCobranca({ valorCentavos: 0 }))),
    ).toMatchObject({ codigo: 'valor_invalido' });
    expect(
      await erroDe(provedor(chave).criarCobranca(novaCobranca({ chaveIdempotencia: 'x' }))),
    ).toMatchObject({ codigo: 'chave_invalida' });
    expect(asaas.requisicoes.length).toBe(antes);
  });
});

describe('ProvedorPagamentoAsaas: cartão pela fatura hospedada (fatia 4a)', () => {
  it('cria a cobrança CREDIT_CARD e devolve a fatura, sem código Pix nem QR', async () => {
    const chave = asaas.novaConta();
    const dados = novaCobranca({ metodo: 'cartao' });
    const criada = await provedor(chave).criarCobranca(dados);
    expect(criada.status).toBe('pendente');
    expect(criada.pixCopiaCola).toBeNull();
    expect(criada.urlPagamento).toMatch(/^https:\/\/sandbox\.asaas\.com\/i\/[0-9a-f]+$/);
    const cobranca = asaas.conta(chave).cobrancas.get(criada.idExterno)!;
    expect(cobranca).toMatchObject({ billingType: 'CREDIT_CARD', value: 129.9 });
    expect(cobranca.description).not.toMatch(/Ana|5299/);
    expect(criada.urlPagamento).toBe(cobranca.invoiceUrl);
    const minhas = asaas.requisicoes.filter((r) => r.chave === chave);
    expect(minhas.some((r) => r.caminho.endsWith('/pixQrCode'))).toBe(false);
    // Repetir devolve a mesma fatura.
    expect(await provedor(chave).criarCobranca(dados)).toEqual(criada);
  });

  it('fatura fora dos hosts do Asaas: resposta_invalida, e o endereço não vai ao log', async () => {
    const chave = asaas.novaConta();
    asaas.hostFatura = 'golpe.exemplo.com';
    const erro = await erroDe(provedor(chave).criarCobranca(novaCobranca({ metodo: 'cartao' })));
    expect(erro).toMatchObject({ codigo: 'resposta_invalida', repetivel: true });
    expect(JSON.stringify(logs)).not.toContain('golpe');
  });

  it('a mesma chave com outra forma de pagamento: chave_reutilizada', async () => {
    const chave = asaas.novaConta();
    const dados = novaCobranca();
    await provedor(chave).criarCobranca(dados);
    const erro = await erroDe(provedor(chave).criarCobranca({ ...dados, metodo: 'cartao' }));
    expect(erro).toMatchObject({ codigo: 'chave_reutilizada', repetivel: false });
  });

  it('cancelar: apaga a pendente; de novo, cancelada (idempotente); desconhecida, inexistente', async () => {
    const chave = asaas.novaConta();
    const p = provedor(chave);
    const { idExterno } = await p.criarCobranca(novaCobranca({ metodo: 'cartao' }));
    expect(await p.cancelarCobranca(idExterno)).toBe('cancelada');
    expect(asaas.conta(chave).cobrancas.get(idExterno)!.deleted).toBe(true);
    expect((await p.consultarCobranca(idExterno))?.status).toBe('cancelado');
    expect(await p.cancelarCobranca(idExterno)).toBe('cancelada');
    expect(await p.cancelarCobranca('pay_inexistente')).toBe('inexistente');
    const antes = asaas.requisicoes.length;
    expect(await p.cancelarCobranca('../customers')).toBe('inexistente');
    expect(asaas.requisicoes.length).toBe(antes);
  });

  it('cancelar a já paga: ja_paga (o Asaas recusa e a consulta decide)', async () => {
    const chave = asaas.novaConta();
    const p = provedor(chave);
    const { idExterno } = await p.criarCobranca(novaCobranca({ metodo: 'cartao' }));
    asaas.mudarStatus(chave, idExterno, 'CONFIRMED');
    expect(await p.cancelarCobranca(idExterno)).toBe('ja_paga');
    expect(asaas.conta(chave).cobrancas.get(idExterno)!.deleted).toBe(false);
  });

  it('recusa com a cobrança ainda pendente: erro repetível (a fila tenta de novo)', async () => {
    const chave = asaas.novaConta();
    const p = provedor(chave);
    const { idExterno } = await p.criarCobranca(novaCobranca({ metodo: 'cartao' }));
    asaas.recusarRemocao = true;
    expect(await erroDe(p.cancelarCobranca(idExterno))).toMatchObject({
      codigo: 'cancelamento_recusado',
      repetivel: true,
    });
    // Em análise de risco o Asaas também recusa.
    asaas.mudarStatus(chave, idExterno, 'AWAITING_RISK_ANALYSIS');
    expect(await erroDe(p.cancelarCobranca(idExterno))).toMatchObject({
      codigo: 'cancelamento_recusado',
    });
    asaas.falhar(503);
    expect(await erroDe(p.cancelarCobranca(idExterno))).toMatchObject({
      codigo: 'provedor_indisponivel',
    });
  });

  it('isolamento: a conta B não cancela a cobrança da conta A', async () => {
    const chaveA = asaas.novaConta();
    const { idExterno } = await provedor(chaveA).criarCobranca(novaCobranca({ metodo: 'cartao' }));
    expect(await provedor(asaas.novaConta()).cancelarCobranca(idExterno)).toBe('inexistente');
    expect(asaas.conta(chaveA).cobrancas.get(idExterno)!.deleted).toBe(false);
  });
});

describe('urlFatura', () => {
  const hosts = new Set(['www.asaas.com', 'sandbox.asaas.com']);
  it('só https, host da lista, sem usuário nem porta, até 500 caracteres', () => {
    expect(urlFatura('https://www.asaas.com/i/123', hosts)).toBe('https://www.asaas.com/i/123');
    expect(urlFatura('https://sandbox.asaas.com/i/abc', hosts)).not.toBeNull();
    expect(urlFatura('http://www.asaas.com/i/123', hosts)).toBeNull();
    expect(urlFatura('https://www.asaas.com.golpe.com/i/1', hosts)).toBeNull();
    expect(urlFatura('https://user@www.asaas.com/i/1', hosts)).toBeNull();
    expect(urlFatura('https://www.asaas.com:8443/i/1', hosts)).toBeNull();
    expect(urlFatura(`https://www.asaas.com/i/${'a'.repeat(490)}`, hosts)).toBeNull();
    expect(urlFatura('javascript:alert(1)', hosts)).toBeNull();
    expect(urlFatura(null, hosts)).toBeNull();
    expect(urlFatura('', hosts)).toBeNull();
  });
});

describe('ProvedorPagamentoAsaas: erros normalizados (sem CPF, corpo nem mensagem do Asaas)', () => {
  it.each([
    [401, 'credenciais_invalidas', false],
    [403, 'credenciais_invalidas', false],
    [429, 'limite_provedor', true],
    [500, 'provedor_indisponivel', true],
    [503, 'provedor_indisponivel', true],
    [400, 'requisicao_recusada', false],
    [422, 'requisicao_recusada', false],
  ] as const)('HTTP %i → %s (repetível: %s)', async (status, codigo, repetivel) => {
    const chave = asaas.novaConta();
    asaas.falhar(status);
    const erro = await erroDe(provedor(chave).criarCobranca(novaCobranca()));
    expect(erro).toMatchObject({ codigo, repetivel });
    // O log leva método, caminho sem consulta e status; nunca a consulta com o CPF.
    expect(logs[0]!.dados).toMatchObject({ metodo: 'GET', caminho: '/v3/payments', status });
  });

  it('400 do Asaas: só o código do erro vai ao log, se for um identificador', async () => {
    const chave = asaas.novaConta();
    // Cliente sem nome: o Asaas falso recusa ecoando o CPF na descrição.
    const cliente = new ClienteAsaas({
      urlBase: asaas.url,
      chaveApi: chave,
      timeoutMs: 2_000,
      versao: 'x',
      log: { warn: (dados, mensagem) => logs.push({ dados, mensagem }) },
    });
    logs = [];
    const { z } = await import('zod');
    const erro = await erroDe(cliente.post('/customers', { cpfCnpj: CPF }, z.object({})));
    expect(erro.codigo).toBe('requisicao_recusada');
    expect(logs[0]!.dados).toEqual({
      metodo: 'POST',
      caminho: '/v3/customers',
      status: 400,
      codigo: 'invalid_object',
    });
  });

  it('chave desconhecida no Asaas: credenciais_invalidas', async () => {
    const erro = await erroDe(provedor(`$aact_hmlg_${'0'.repeat(48)}`).testarConexao());
    expect(erro).toMatchObject({ codigo: 'credenciais_invalidas', repetivel: false });
  });

  it('timeout: provedor_indisponivel repetível', async () => {
    const chave = asaas.novaConta();
    asaas.atrasar(1_500);
    const erro = await erroDe(provedor(chave, 500).criarCobranca(novaCobranca()));
    expect(erro).toMatchObject({ codigo: 'provedor_indisponivel', repetivel: true });
    expect(logs[0]!.dados).toMatchObject({ motivo: 'timeout' });
  });

  it('falha de rede: provedor_indisponivel repetível', async () => {
    const cliente = new ClienteAsaas({
      urlBase: 'http://127.0.0.1:1/v3',
      chaveApi: 'qualquer-chave-com-mais-de-trinta-caracteres',
      timeoutMs: 2_000,
      versao: 'x',
      log: { warn: (dados, mensagem) => logs.push({ dados, mensagem }) },
    });
    logs = [];
    const erro = await erroDe(
      new ProvedorPagamentoAsaas(LOJA, cliente, SEM_WEBHOOK, HOSTS_FATURA).testarConexao(),
    );
    expect(erro).toMatchObject({ codigo: 'provedor_indisponivel', repetivel: true });
  });

  it('resposta maior que o teto: resposta_invalida, sem ler tudo', async () => {
    const grande = 'x'.repeat(TETO_RESPOSTA_ASAAS + 1);
    for (const cabecalhos of [{}, { 'content-length': String(grande.length) }]) {
      const cliente = new ClienteAsaas({
        urlBase: asaas.url,
        chaveApi: asaas.novaConta(),
        timeoutMs: 2_000,
        versao: 'x',
        log: { warn: (dados, mensagem) => logs.push({ dados, mensagem }) },
        fetch: () => Promise.resolve(new Response(grande, { headers: cabecalhos })),
      });
      logs = [];
      const { z } = await import('zod');
      const erro = await erroDe(cliente.get('/webhooks', z.unknown()));
      expect(erro).toMatchObject({ codigo: 'resposta_invalida', repetivel: true });
    }
  });

  it('resposta fora do formato: resposta_invalida, com só os nomes dos campos no log', async () => {
    const cliente = new ClienteAsaas({
      urlBase: asaas.url,
      chaveApi: asaas.novaConta(),
      timeoutMs: 2_000,
      versao: 'x',
      log: { warn: (dados, mensagem) => logs.push({ dados, mensagem }) },
      fetch: () => Promise.resolve(new Response(JSON.stringify({ data: [{ id: CPF }] }))),
    });
    logs = [];
    const { z } = await import('zod');
    const erro = await erroDe(
      cliente.get('/customers', z.object({ data: z.array(z.object({ id: z.number() })) })),
    );
    expect(erro.codigo).toBe('resposta_invalida');
    expect(logs[0]!.dados).toMatchObject({ campos: ['data.0.id'] });
  });
});

describe('ProvedorPagamentoAsaas: consulta e o resto da interface', () => {
  it('consulta: status mapeado, valor em centavos, a loja da integração e a chave', async () => {
    const chave = asaas.novaConta();
    const p = provedor(chave);
    const dados = novaCobranca();
    const { idExterno } = await p.criarCobranca(dados);
    expect(await p.consultarCobranca(idExterno)).toEqual({
      idExterno,
      status: 'pendente',
      valorCentavos: 12990,
      tenantId: LOJA,
      chaveIdempotencia: dados.chaveIdempotencia,
      estornoEmAndamento: false,
    });
    asaas.mudarStatus(chave, idExterno, 'RECEIVED');
    expect((await p.consultarCobranca(idExterno))?.status).toBe('pago');
    asaas.apagar(chave, idExterno);
    expect((await p.consultarCobranca(idExterno))?.status).toBe('cancelado');
  });

  it('consulta: 404, id malformado ou cobrança sem chave nossa dão null', async () => {
    const chave = asaas.novaConta();
    const p = provedor(chave);
    expect(await p.consultarCobranca('pay_inexistente')).toBeNull();
    const antes = asaas.requisicoes.length;
    expect(await p.consultarCobranca('../customers')).toBeNull();
    expect(asaas.requisicoes.length).toBe(antes);
    const { idExterno } = await p.criarCobranca(novaCobranca());
    asaas.conta(chave).cobrancas.get(idExterno)!.externalReference = 'criada-a-mao';
    expect(await p.consultarCobranca(idExterno)).toBeNull();
  });

  it('isolamento: a cobrança de uma conta não aparece na outra (cada chave é uma conta)', async () => {
    const chaveA = asaas.novaConta();
    const chaveB = asaas.novaConta();
    const { idExterno } = await provedor(chaveA).criarCobranca(novaCobranca());
    expect(await provedor(chaveB).consultarCobranca(idExterno)).toBeNull();
    expect(asaas.conta(chaveB).cobrancas.size).toBe(0);
  });
});

describe('ProvedorPagamentoAsaas: estorno total (fatia 5a)', () => {
  /** Cobrança Pix paga na conta, e os dados do estorno dela. */
  async function cobrancaPaga(chave: string, status = 'RECEIVED') {
    const dados = novaCobranca();
    const { idExterno } = await provedor(chave).criarCobranca(dados);
    asaas.mudarStatus(chave, idExterno, status);
    return {
      idExterno,
      estorno: {
        idExterno,
        chaveCobranca: dados.chaveIdempotencia,
        valorCentavos: dados.valorCentavos,
        chaveIdempotencia: `estorno:${randomUUID()}`,
      },
    };
  }

  const pedidosDeEstorno = (chave: string, idExterno: string) =>
    asaas.requisicoes.filter(
      (r) =>
        r.chave === chave &&
        r.metodo === 'POST' &&
        r.caminho === `/v3/payments/${idExterno}/refund`,
    );

  it('estorna o total (sem value) com descrição fixa e fica em andamento até o Asaas concluir', async () => {
    const chave = asaas.novaConta();
    const { idExterno, estorno } = await cobrancaPaga(chave);
    const p = provedor(chave);
    expect(await p.estornar(estorno)).toBe('solicitado');
    const [pedido] = pedidosDeEstorno(chave, idExterno);
    // Estorno total: sem `value`, só a descrição.
    expect(Object.keys(pedido!.corpo as object)).toEqual(['description']);
    expect(JSON.stringify(pedido!.corpo)).not.toMatch(/Ana|5299|ana\.souza/);
    expect(await p.consultarCobranca(idExterno)).toMatchObject({
      status: 'pendente',
      estornoEmAndamento: true,
    });
    asaas.concluirEstorno(chave, idExterno);
    expect(await p.consultarCobranca(idExterno)).toMatchObject({
      status: 'estornado',
      estornoEmAndamento: false,
    });
  });

  it('idempotente: em andamento devolve solicitado e já estornado devolve ja_estornado, sem pedir outro', async () => {
    const chave = asaas.novaConta();
    const { idExterno, estorno } = await cobrancaPaga(chave, 'CONFIRMED');
    const p = provedor(chave);
    expect(await p.estornar(estorno)).toBe('solicitado');
    expect(await p.estornar(estorno)).toBe('solicitado');
    asaas.concluirEstorno(chave, idExterno);
    expect(await p.estornar(estorno)).toBe('ja_estornado');
    expect(pedidosDeEstorno(chave, idExterno)).toHaveLength(1);
    expect(asaas.estornos(chave, idExterno)).toBe(1);
  });

  it('chargeback não conta como estornado: nao_estornavel, sem pedir estorno', async () => {
    const chave = asaas.novaConta();
    const { idExterno, estorno } = await cobrancaPaga(chave, 'CHARGEBACK_REQUESTED');
    expect((await provedor(chave).consultarCobranca(idExterno))?.status).toBe('contestado');
    expect(await erroDe(provedor(chave).estornar(estorno))).toMatchObject({
      codigo: 'nao_estornavel',
    });
    expect(pedidosDeEstorno(chave, idExterno)).toHaveLength(0);
  });

  it('estorno vivo na lista refunds com a cobrança ainda RECEIVED: em andamento, sem pedir outro', async () => {
    const chave = asaas.novaConta();
    const { idExterno, estorno } = await cobrancaPaga(chave);
    asaas.conta(chave).cobrancas.get(idExterno)!.refunds = [
      { status: 'AWAITING_CRITICAL_ACTION_AUTHORIZATION', value: 129.9, description: null },
    ];
    expect(await provedor(chave).estornar(estorno)).toBe('solicitado');
    expect(pedidosDeEstorno(chave, idExterno)).toHaveLength(0);
  });

  it('resposta perdida depois de aceito (timeout): repetível, e a nova tentativa não pede outro', async () => {
    const chave = asaas.novaConta();
    const { idExterno, estorno } = await cobrancaPaga(chave);
    asaas.perderRespostaDoEstorno = true;
    expect(await erroDe(provedor(chave).estornar(estorno))).toMatchObject({
      codigo: 'provedor_indisponivel',
      repetivel: true,
    });
    expect(await provedor(chave).estornar(estorno)).toBe('solicitado');
    expect(asaas.estornos(chave, idExterno)).toBe(1);
  });

  it('400 do Asaas (saldo insuficiente): estorno_recusado, não repetível, sem a descrição do Asaas', async () => {
    const chave = asaas.novaConta();
    const { estorno } = await cobrancaPaga(chave);
    asaas.recusarEstorno = true;
    const erro = await erroDe(provedor(chave).estornar(estorno));
    expect(erro).toMatchObject({ codigo: 'estorno_recusado', repetivel: false });
    expect(JSON.stringify({ m: erro.message, logs })).not.toContain('Saldo insuficiente para');
  });

  it('cobrança não paga: nao_estornavel; desconhecida (404): cobranca_inexistente', async () => {
    const chave = asaas.novaConta();
    const dados = novaCobranca();
    const { idExterno } = await provedor(chave).criarCobranca(dados);
    const estorno = {
      idExterno,
      chaveCobranca: dados.chaveIdempotencia,
      valorCentavos: dados.valorCentavos,
      chaveIdempotencia: 'estorno:x',
    };
    expect(await erroDe(provedor(chave).estornar(estorno))).toMatchObject({
      codigo: 'nao_estornavel',
      repetivel: false,
    });
    expect(
      await erroDe(provedor(chave).estornar({ ...estorno, idExterno: 'pay_naoexiste' })),
    ).toMatchObject({ codigo: 'cobranca_inexistente', repetivel: false });
    expect(
      await erroDe(provedor(chave).estornar({ ...estorno, idExterno: '../webhooks' })),
    ).toMatchObject({ codigo: 'cobranca_inexistente' });
    expect(pedidosDeEstorno(chave, idExterno)).toHaveLength(0);
  });

  it('cobrança de outra chave (outra loja na mesma conta): cobranca_inexistente, nada estornado', async () => {
    const chave = asaas.novaConta();
    const { idExterno, estorno } = await cobrancaPaga(chave);
    expect(
      await erroDe(provedor(chave).estornar({ ...estorno, chaveCobranca: randomUUID() })),
    ).toMatchObject({ codigo: 'cobranca_inexistente', repetivel: false });
    expect(asaas.estornos(chave, idExterno)).toBe(0);
  });

  it('isolamento: a conta B não estorna a cobrança da conta A', async () => {
    const chaveA = asaas.novaConta();
    const chaveB = asaas.novaConta();
    const { idExterno, estorno } = await cobrancaPaga(chaveA);
    expect(await erroDe(provedor(chaveB).estornar(estorno))).toMatchObject({
      codigo: 'cobranca_inexistente',
    });
    expect(asaas.estornos(chaveA, idExterno)).toBe(0);
  });

  it('chave recusada (401) e Asaas fora do ar: erros normalizados', async () => {
    const chave = asaas.novaConta();
    const { estorno } = await cobrancaPaga(chave);
    expect(await erroDe(provedor('$aact_hmlg_desconhecida').estornar(estorno))).toMatchObject({
      codigo: 'credenciais_invalidas',
      repetivel: false,
    });
    asaas.falhar(503);
    expect(await erroDe(provedor(chave).estornar(estorno))).toMatchObject({
      codigo: 'provedor_indisponivel',
      repetivel: true,
    });
  });
});

describe('ProvedorPagamentoAsaas: teste de conexão e webhook na conta (fatia 3c)', () => {
  const comWebhook = (chave: string, token = TOKEN) =>
    provedor(chave, 2_000, { url: URL_WEBHOOK, token });

  it('sem URL pública: só a lista de webhooks, leve e autenticada (nada criado)', async () => {
    const chave = asaas.novaConta();
    const inicio = asaas.requisicoes.length;
    await provedor(chave).testarConexao();
    expect(asaas.requisicoes.slice(inicio)).toMatchObject([
      { metodo: 'GET', caminho: '/v3/webhooks', consulta: { limit: '1' }, chave },
    ]);
    expect(asaas.conta(chave).webhooks.size).toBe(0);
  });

  it('cria o webhook da loja: URL, token, eventos de cobrança, envio em ordem, sem e-mail', async () => {
    const chave = asaas.novaConta();
    await comWebhook(chave).testarConexao();
    const [webhook, ...outros] = [...asaas.conta(chave).webhooks.values()];
    expect(outros).toHaveLength(0);
    expect(webhook).toMatchObject({
      url: URL_WEBHOOK,
      authToken: TOKEN,
      enabled: true,
      interrupted: false,
      sendType: 'SEQUENTIALLY',
      email: null,
      events: [...EVENTOS_WEBHOOK_ASAAS],
    });
    expect(asaas.requisicoes.at(-2)).toMatchObject({ consulta: { limit: '100' } });
  });

  it('testar de novo atualiza o existente (token novo, fila destravada), sem criar outro', async () => {
    const chave = asaas.novaConta();
    await comWebhook(chave).testarConexao();
    const [criado] = [...asaas.conta(chave).webhooks.values()];
    criado!.interrupted = true;
    criado!.enabled = false;
    const novoToken = 'nOv0-'.repeat(8) + 'xy';
    await comWebhook(chave, novoToken).testarConexao();
    expect(asaas.conta(chave).webhooks.size).toBe(1);
    expect(asaas.requisicoes.at(-1)).toMatchObject({
      metodo: 'PUT',
      caminho: `/v3/webhooks/${criado!.id}`,
    });
    expect(criado).toMatchObject({ authToken: novoToken, interrupted: false, enabled: true });
  });

  it('10 webhooks na conta sem o nosso: webhooks_esgotados, não repetível', async () => {
    const chave = asaas.novaConta();
    for (let i = 0; i < 10; i++) {
      asaas.conta(chave).webhooks.set(`w${i}`, {
        id: `w${i}`,
        name: 'Outro sistema',
        url: `https://outro.teste/${i}`,
        email: 'ti@outro.teste',
        enabled: true,
        interrupted: false,
        authToken: null,
        sendType: 'SEQUENTIALLY',
        events: ['PAYMENT_CREATED'],
      });
    }
    const erro = await erroDe(comWebhook(chave).testarConexao());
    expect(erro).toMatchObject({ codigo: 'webhooks_esgotados', repetivel: false });
    expect(asaas.conta(chave).webhooks.size).toBe(10);

    // Com o nosso entre os 10, atualiza normalmente.
    asaas.conta(chave).webhooks.get('w3')!.url = URL_WEBHOOK;
    await comWebhook(chave).testarConexao();
    expect(asaas.conta(chave).webhooks.get('w3')!.authToken).toBe(TOKEN);
  });

  it('erros normalizados: chave recusada, Asaas fora do ar e recusa da criação', async () => {
    expect(await erroDe(comWebhook(`$aact_hmlg_${'0'.repeat(48)}`).testarConexao())).toMatchObject({
      codigo: 'credenciais_invalidas',
    });
    const chave = asaas.novaConta();
    asaas.falhar(503);
    expect(await erroDe(comWebhook(chave).testarConexao())).toMatchObject({
      codigo: 'provedor_indisponivel',
      repetivel: true,
    });
    // Token fora das regras do Asaas (curto): a criação é recusada (400).
    expect(await erroDe(comWebhook(chave, 'curto').testarConexao())).toMatchObject({
      codigo: 'requisicao_recusada',
      repetivel: false,
    });
  });
});

describe('ProvedorPagamentoAsaas: validarWebhook (fatia 3c)', () => {
  const p = () => provedor(asaas.novaConta());
  const corpo = (dados: unknown) => Buffer.from(JSON.stringify(dados));
  const valido = eventoWebhook('pay_080225913252');

  it('token certo e evento de cobrança: o id do evento e o da cobrança', () => {
    expect(p().validarWebhook({ 'asaas-access-token': TOKEN }, corpo(valido))).toEqual({
      eventoExternoId: valido.id,
      idExterno: 'pay_080225913252',
    });
    // Qualquer evento com payment.id: nada é confiado sem a consulta.
    const outro = eventoWebhook('pay_1', 'PAYMENT_OVERDUE');
    expect(p().validarWebhook({ 'asaas-access-token': TOKEN }, corpo(outro))).not.toBeNull();
  });

  it('token errado, de outro tamanho, vazio, ausente ou em lista: null', () => {
    for (const token of [
      `${TOKEN.slice(0, -1)}Z`,
      `${TOKEN}x`,
      TOKEN.slice(0, 10),
      '',
      undefined,
      [TOKEN],
      [TOKEN, TOKEN],
    ]) {
      expect(
        p().validarWebhook({ 'asaas-access-token': token }, corpo(valido)),
        JSON.stringify(token),
      ).toBeNull();
    }
    expect(p().validarWebhook({}, corpo(valido))).toBeNull();
    // A chave de API no lugar do token não serve.
    expect(p().validarWebhook({ access_token: TOKEN }, corpo(valido))).toBeNull();
  });

  it('o log diz o motivo (token ou corpo, com os nomes dos campos), nunca valores', () => {
    const registros: { dados: Record<string, unknown>; mensagem: string }[] = [];
    const cliente = new ClienteAsaas({
      urlBase: asaas.url,
      chaveApi: asaas.novaConta(),
      timeoutMs: 2_000,
      versao: 'x',
      log: { warn: () => undefined },
    });
    const comLog = new ProvedorPagamentoAsaas(LOJA, cliente, SEM_WEBHOOK, HOSTS_FATURA, {
      warn: (dados, mensagem) => registros.push({ dados, mensagem }),
    });
    comLog.validarWebhook({ 'asaas-access-token': 'errado'.repeat(8) }, corpo(valido));
    comLog.validarWebhook({ 'asaas-access-token': TOKEN }, corpo({ ...valido, id: 'x.y' }));
    expect(registros.map((r) => r.dados)).toEqual([
      { motivo: 'token' },
      { motivo: 'corpo', campos: ['id'] },
    ]);
    expect(JSON.stringify(registros)).not.toContain('errado');
    expect(JSON.stringify(registros)).not.toContain(TOKEN);
  });

  it('corpo malformado, id sem evt_, sem payment ou com payment.id inválido: null', () => {
    const h = { 'asaas-access-token': TOKEN };
    for (const bruto of [
      Buffer.from('não é json'),
      Buffer.from('null'),
      corpo([valido]),
      corpo({ ...valido, id: '05b708f961d739ea7eba7e4db318f621' }),
      corpo({ ...valido, id: 'evt_' }),
      corpo({ ...valido, id: `evt_${'a'.repeat(151)}` }),
      corpo({ ...valido, id: 'evt_a/../b' }),
      corpo({ ...valido, event: 'payment received' }),
      corpo({ id: valido.id, event: valido.event }),
      corpo({ ...valido, payment: { id: '../pay_1' } }),
      corpo({ ...valido, payment: { id: 123 } }),
      corpo({ ...valido, payment: { id: '' } }),
    ]) {
      expect(p().validarWebhook(h, bruto), bruto.toString().slice(0, 60)).toBeNull();
    }
  });
});
