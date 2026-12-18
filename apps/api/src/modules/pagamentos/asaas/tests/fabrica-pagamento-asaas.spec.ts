import { describe, expect, it, vi } from 'vitest';
import { CredenciaisIlegiveisError } from '../../../integracoes/credenciais.js';
import type { IntegracaoParaAdaptador } from '../../../integracoes/integracoes.leitura.js';
import { FabricasPagamento } from '../../fabricas-pagamento.js';
import { credenciaisAsaasSchema, FabricaPagamentoAsaas } from '../fabrica-pagamento-asaas.js';

const CHAVE = `$aact_hmlg_${'ab12'.repeat(12)}`;
const config = {
  NODE_ENV: 'development' as const,
  PERMITIR_ADAPTADORES_FALSOS: 'nao' as const,
  API_URL_PUBLICA: 'https://api.teste' as string | undefined,
  IPS_WEBHOOK_ASAAS: ['52.67.12.206', '2001:db8:1:2::5'],
  ASAAS_URL_SANDBOX: 'https://sandbox.teste/v3',
  ASAAS_URL_PRODUCAO: 'https://producao.teste/v3',
  ASAAS_TIMEOUT_MS: 1_000,
  ASAAS_HOSTS_FATURA: ['sandbox.asaas.com'],
  APP_VERSION: 'teste',
};

function integracao(extra: Partial<IntegracaoParaAdaptador> = {}): IntegracaoParaAdaptador {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: '11111111-1111-4111-8111-111111111111',
    categoria: 'pagamento',
    provedor: 'asaas',
    ambiente: 'sandbox',
    ativa: true,
    credenciais: {
      ...new FabricaPagamentoAsaas(config).prepararCredenciais({ chaveApi: CHAVE }).guardar,
    },
    atualizadoEm: new Date(),
    ...extra,
  };
}

describe('FabricaPagamentoAsaas', () => {
  it('guarda a chave e um token de webhook novo a cada conexão; a dica é o fim da chave', () => {
    const fabrica = new FabricaPagamentoAsaas(config);
    const a = fabrica.prepararCredenciais({ chaveApi: CHAVE });
    const b = fabrica.prepararCredenciais({ chaveApi: CHAVE });
    expect(a.dica).toBe('…ab12');
    const guardadaA = credenciaisAsaasSchema.parse(a.guardar);
    const guardadaB = credenciaisAsaasSchema.parse(b.guardar);
    expect(guardadaA.chaveApi).toBe(CHAVE);
    expect(guardadaA.tokenWebhook).toHaveLength(43);
    expect(guardadaA.tokenWebhook).not.toBe(guardadaB.tokenWebhook);
  });

  it('fora de produção: disponível, nos dois ambientes; exige credencial', () => {
    const fabrica = new FabricaPagamentoAsaas(config);
    expect(fabrica).toMatchObject({ nome: 'asaas', disponivel: true, semCredenciais: false });
    expect(fabrica.ambientePermitido('sandbox')).toBe(true);
    expect(fabrica.ambientePermitido('producao')).toBe(true);
  });

  it('em produção: disponível sem liberação (fatia 3c), mas sem o sandbox (pagamento sem dinheiro)', () => {
    const producao = { ...config, NODE_ENV: 'production' as const };
    const fabrica = new FabricaPagamentoAsaas(producao);
    expect(fabrica.disponivel).toBe(true);
    expect(fabrica.ambientePermitido('producao')).toBe(true);
    expect(fabrica.ambientePermitido('sandbox')).toBe(false);
    // O sandbox só onde os adaptadores falsos valem (compose local de réplicas).
    const comFalsos = new FabricaPagamentoAsaas({
      ...producao,
      PERMITIR_ADAPTADORES_FALSOS: 'sim',
    });
    expect(comFalsos.ambientePermitido('sandbox')).toBe(true);
  });

  it('IPs do webhook normalizados como os tetos (IPv6 pela rede /64)', () => {
    const fabrica = new FabricaPagamentoAsaas(config);
    expect([...fabrica.ipsWebhook]).toEqual(['52.67.12.206', '2001:db8:1:2::/64']);
    const fabricas = new FabricasPagamento([fabrica]);
    expect(fabricas.ipDoProvedor('asaas', '52.67.12.206')).toBe(true);
    expect(fabricas.ipDoProvedor('asaas', '2001:db8:1:2::/64')).toBe(true);
    expect(fabricas.ipDoProvedor('asaas', '203.0.113.1')).toBe(false);
    expect(fabricas.ipDoProvedor('asaas', null)).toBe(false);
    expect(fabricas.ipDoProvedor('falso', '52.67.12.206')).toBe(false);
  });

  it('a URL do webhook leva a loja da integração; sem API_URL_PUBLICA, nenhuma', async () => {
    const corpos: { metodo: string; caminho: string; corpo: unknown }[] = [];
    const fetchFalso = vi.fn((url: URL, init: RequestInit) => {
      corpos.push({
        metodo: init.method!,
        caminho: url.pathname,
        corpo: init.body ? JSON.parse(init.body as string) : null,
      });
      const resposta =
        init.method === 'GET'
          ? { object: 'list', data: [] }
          : { id: 'b1c2', url: 'https://api.teste/x' };
      return Promise.resolve(new Response(JSON.stringify(resposta), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchFalso);
    try {
      const fabrica = new FabricaPagamentoAsaas(config);
      const dados = integracao();
      await fabrica.montar(dados).testarConexao();
      expect(corpos.at(-1)).toMatchObject({
        metodo: 'POST',
        caminho: '/v3/webhooks',
        corpo: {
          url: `https://api.teste/webhooks/pagamentos/asaas/${dados.tenantId}`,
          authToken: credenciaisAsaasSchema.parse(dados.credenciais).tokenWebhook,
        },
      });

      corpos.length = 0;
      await new FabricaPagamentoAsaas({ ...config, API_URL_PUBLICA: undefined })
        .montar(dados)
        .testarConexao();
      expect(corpos).toEqual([{ metodo: 'GET', caminho: '/v3/webhooks', corpo: null }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('monta o adaptador; credencial fora do formato conta como ilegível', () => {
    const fabrica = new FabricaPagamentoAsaas(config);
    expect(fabrica.montar(integracao()).nome).toBe('asaas');
    for (const credenciais of [
      null,
      {},
      { chaveApi: CHAVE },
      { chaveApi: 'curta', tokenWebhook: 'x' },
    ]) {
      expect(
        () => fabrica.montar(integracao({ credenciais })),
        JSON.stringify(credenciais),
      ).toThrow(CredenciaisIlegiveisError);
    }
  });
});

describe('FabricasPagamento com o Asaas', () => {
  it('integração em sandbox não monta onde o sandbox não vale (uma antiga gravada antes)', () => {
    const producao = { ...config, NODE_ENV: 'production' as const };
    const fabricas = new FabricasPagamento([new FabricaPagamentoAsaas(producao)]);
    expect(fabricas.montar(integracao({ ambiente: 'sandbox' }))).toBeNull();
    expect(fabricas.montar(integracao({ ambiente: 'producao' }))?.nome).toBe('asaas');
  });
});
