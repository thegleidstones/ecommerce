import { describe, expect, it } from 'vitest';
import { CredenciaisIlegiveisError } from '../../../integracoes/credenciais.js';
import type { IntegracaoParaAdaptador } from '../../../integracoes/integracoes.leitura.js';
import { FabricasPagamento } from '../../fabricas-pagamento.js';
import { credenciaisAsaasSchema, FabricaPagamentoAsaas } from '../fabrica-pagamento-asaas.js';

const CHAVE = `$aact_hmlg_${'ab12'.repeat(12)}`;
const config = {
  NODE_ENV: 'development' as const,
  PERMITIR_ADAPTADORES_FALSOS: 'nao' as const,
  PERMITIR_ASAAS_EM_PRODUCAO: 'nao' as const,
  ASAAS_URL_SANDBOX: 'https://sandbox.teste/v3',
  ASAAS_URL_PRODUCAO: 'https://producao.teste/v3',
  ASAAS_TIMEOUT_MS: 1_000,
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

  it('em produção: só com PERMITIR_ASAAS_EM_PRODUCAO=sim, e sem o sandbox (pagamento sem dinheiro)', () => {
    const producao = { ...config, NODE_ENV: 'production' as const };
    expect(new FabricaPagamentoAsaas(producao).disponivel).toBe(false);
    const liberado = new FabricaPagamentoAsaas({ ...producao, PERMITIR_ASAAS_EM_PRODUCAO: 'sim' });
    expect(liberado.disponivel).toBe(true);
    expect(liberado.ambientePermitido('producao')).toBe(true);
    expect(liberado.ambientePermitido('sandbox')).toBe(false);
    // O sandbox só onde os adaptadores falsos valem (compose local de réplicas).
    const comFalsos = new FabricaPagamentoAsaas({
      ...producao,
      PERMITIR_ASAAS_EM_PRODUCAO: 'sim',
      PERMITIR_ADAPTADORES_FALSOS: 'sim',
    });
    expect(comFalsos.ambientePermitido('sandbox')).toBe(true);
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
    const producao = {
      ...config,
      NODE_ENV: 'production' as const,
      PERMITIR_ASAAS_EM_PRODUCAO: 'sim' as const,
    };
    const fabricas = new FabricasPagamento([new FabricaPagamentoAsaas(producao)]);
    expect(fabricas.montar(integracao({ ambiente: 'sandbox' }))).toBeNull();
    expect(fabricas.montar(integracao({ ambiente: 'producao' }))?.nome).toBe('asaas');
  });
});
