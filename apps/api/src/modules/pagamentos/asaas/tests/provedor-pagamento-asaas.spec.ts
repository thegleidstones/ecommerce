import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AsaasFalso } from '../../../../../test/apoio/asaas-falso.js';
import { validarBrCode } from '../../br-code.js';
import { chaveCobranca } from '../../chave-cobranca.js';
import { ErroProvedorPagamento, type NovaCobranca } from '../../provedor-pagamento.js';
import { ClienteAsaas, TETO_RESPOSTA_ASAAS } from '../cliente-asaas.js';
import { ProvedorPagamentoAsaas } from '../provedor-pagamento-asaas.js';

const LOJA = '11111111-1111-4111-8111-111111111111';
const CPF = '52998224725';
const NOME = 'Ana Souza Pereira';
const EMAIL = 'ana.souza@exemplo.com';

let asaas: AsaasFalso;
let logs: { dados: Record<string, unknown>; mensagem: string }[];

beforeAll(async () => {
  asaas = await AsaasFalso.iniciar();
});
afterAll(() => asaas?.fechar());
afterEach(() => asaas.limparAlavancas());

function provedor(chaveApi: string, timeoutMs = 2_000) {
  logs = [];
  const cliente = new ClienteAsaas({
    urlBase: asaas.url,
    chaveApi,
    timeoutMs,
    versao: '1.2.3',
    log: { warn: (dados, mensagem) => logs.push({ dados, mensagem }) },
  });
  return new ProvedorPagamentoAsaas(LOJA, cliente);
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
    const erro = await erroDe(new ProvedorPagamentoAsaas(LOJA, cliente).testarConexao());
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

  it('teste de conexão: lista de webhooks, leve e autenticada', async () => {
    const chave = asaas.novaConta();
    await provedor(chave).testarConexao();
    expect(asaas.requisicoes.at(-1)).toMatchObject({
      metodo: 'GET',
      caminho: '/v3/webhooks',
      consulta: { limit: '1' },
      chave,
    });
  });

  it('webhook sempre recusado até a 3c; estorno não suportado', async () => {
    const p = provedor(asaas.novaConta());
    expect(p.validarWebhook()).toBeNull();
    expect(await erroDe(p.estornar())).toMatchObject({ codigo: 'nao_suportado', repetivel: false });
  });
});
