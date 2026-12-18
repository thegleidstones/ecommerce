import { describe, expect, it } from 'vitest';
import { CredenciaisIlegiveisError } from '../../integracoes/credenciais.js';
import type {
  IntegracaoParaAdaptador,
  IntegracoesLeitura,
} from '../../integracoes/integracoes.leitura.js';
import { FabricaPagamentoAsaas } from '../asaas/fabrica-pagamento-asaas.js';
import { FabricasPagamento, type FabricaProvedorPagamento } from '../fabricas-pagamento.js';
import type { ProvedorPagamento } from '../provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from '../resolvedor-provedor-pagamento.js';

const LOJA = '11111111-1111-4111-8111-111111111111';

const adaptador = { nome: 'falso' } as ProvedorPagamento;

function integracao(extra: Partial<IntegracaoParaAdaptador> = {}): IntegracaoParaAdaptador {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: LOJA,
    categoria: 'pagamento',
    provedor: 'falso',
    ambiente: 'sandbox',
    ativa: true,
    credenciais: null,
    atualizadoEm: new Date(),
    ...extra,
  };
}

function fabricaFalso(
  disponivel: boolean,
  metodosSuportados: FabricaProvedorPagamento['metodosSuportados'] = ['pix', 'cartao'],
): FabricaProvedorPagamento {
  return {
    nome: 'falso',
    disponivel,
    semCredenciais: true,
    metodosSuportados,
    montar: () => adaptador,
  };
}

function montar(
  leitura: {
    ativa?: IntegracaoParaAdaptador | null;
    doProvedor?: IntegracaoParaAdaptador | null;
    ilegivel?: boolean;
    metodos?: string[];
  },
  disponivel = true,
  suportados?: FabricaProvedorPagamento['metodosSuportados'],
) {
  const chamadas: string[] = [];
  const falsa = {
    provedorAtivo: (tenantId: string) => {
      chamadas.push(`provedorAtivo:${tenantId}`);
      return Promise.resolve(
        leitura.ativa
          ? { provedor: leitura.ativa.provedor, metodos: leitura.metodos ?? ['pix'] }
          : null,
      );
    },
    ativa: (tenantId: string) => {
      chamadas.push(`ativa:${tenantId}`);
      if (leitura.ilegivel) return Promise.reject(new CredenciaisIlegiveisError());
      return Promise.resolve(leitura.ativa ?? null);
    },
    doProvedor: (tenantId: string, _categoria: string, provedor: string) => {
      chamadas.push(`provedor:${tenantId}:${provedor}`);
      return Promise.resolve(leitura.doProvedor ?? null);
    },
  } as unknown as IntegracoesLeitura;
  const resolvedor = new ResolvedorProvedorPagamento(
    falsa,
    new FabricasPagamento([fabricaFalso(disponivel, suportados)]),
  );
  return { resolvedor, chamadas };
}

describe('ResolvedorProvedorPagamento', () => {
  it('sem provedor: o adaptador da integração ativa da loja', async () => {
    const { resolvedor, chamadas } = montar({ ativa: integracao() });
    expect(await resolvedor.daLoja(LOJA)).toBe(adaptador);
    expect(chamadas).toEqual([`ativa:${LOJA}`]);
  });

  it('com provedor: o daquela integração, ativa ou não', async () => {
    const { resolvedor, chamadas } = montar({ doProvedor: integracao({ ativa: false }) });
    expect(await resolvedor.daLoja(LOJA, 'falso')).toBe(adaptador);
    expect(chamadas).toEqual([`provedor:${LOJA}:falso`]);
  });

  it('sem integração: null, sem cair no falso', async () => {
    const { resolvedor } = montar({});
    expect(await resolvedor.daLoja(LOJA)).toBeNull();
    expect(await resolvedor.daLoja(LOJA, 'falso')).toBeNull();
  });

  it('metodosAtivos não decifra (só lê provedor e métodos) e respeita a disponibilidade', async () => {
    const comAtiva = montar({ ativa: integracao() });
    expect(await comAtiva.resolvedor.metodosAtivos(LOJA)).toEqual(['pix']);
    expect(comAtiva.chamadas).toEqual([`provedorAtivo:${LOJA}`]);
    expect(await montar({}).resolvedor.metodosAtivos(LOJA)).toBeNull();
    expect(await montar({ ativa: integracao() }, false).resolvedor.metodosAtivos(LOJA)).toBeNull();
  });

  it('metodosAtivos: os marcados na integração que o provedor sabe cobrar', async () => {
    const ambos = montar({ ativa: integracao(), metodos: ['pix', 'cartao'] });
    expect(await ambos.resolvedor.metodosAtivos(LOJA)).toEqual(['pix', 'cartao']);
    const soPix = montar({ ativa: integracao(), metodos: ['pix', 'cartao'] }, true, ['pix']);
    expect(await soPix.resolvedor.metodosAtivos(LOJA)).toEqual(['pix']);
    const nenhum = montar({ ativa: integracao(), metodos: ['cartao'] }, true, ['pix']);
    expect(await nenhum.resolvedor.metodosAtivos(LOJA)).toEqual([]);
  });

  it('credencial ilegível conta como sem integração (sem 500)', async () => {
    const { resolvedor } = montar({ ilegivel: true });
    expect(await resolvedor.daLoja(LOJA)).toBeNull();
  });

  it('o falso em produção (indisponível) é recusado mesmo com a integração ativa', async () => {
    const { resolvedor } = montar({ ativa: integracao(), doProvedor: integracao() }, false);
    expect(await resolvedor.daLoja(LOJA)).toBeNull();
    expect(await resolvedor.daLoja(LOJA, 'falso')).toBeNull();
  });
});

describe('FabricasPagamento', () => {
  it('lista e monta só os provedores disponíveis no ambiente', () => {
    expect(new FabricasPagamento([fabricaFalso(true)]).disponiveis()).toEqual(['falso']);
    const semFalso = new FabricasPagamento([fabricaFalso(false)]);
    expect(semFalso.disponiveis()).toEqual([]);
    expect(semFalso.fabrica('falso')).toBeNull();
    expect(semFalso.montar(integracao())).toBeNull();
    // O falso continua sem credencial, para a resposta da integração já gravada.
    expect(semFalso.semCredenciais('falso')).toBe(true);
  });

  it('provedor desconhecido: null', () => {
    const fabricas = new FabricasPagamento([fabricaFalso(true)]);
    expect(fabricas.fabrica('mercadopago')).toBeNull();
    expect(fabricas.montar(integracao({ provedor: 'mercadopago' }))).toBeNull();
  });

  it('o Asaas fica disponível em qualquer ambiente, ao lado do falso', () => {
    const fabricas = new FabricasPagamento([
      fabricaFalso(false),
      new FabricaPagamentoAsaas({
        NODE_ENV: 'development',
        PERMITIR_ADAPTADORES_FALSOS: 'nao',
        API_URL_PUBLICA: undefined,
        IPS_WEBHOOK_ASAAS: [],
        ASAAS_URL_SANDBOX: 'https://sandbox.teste/v3',
        ASAAS_URL_PRODUCAO: 'https://producao.teste/v3',
        ASAAS_TIMEOUT_MS: 1_000,
        ASAAS_HOSTS_FATURA: ['sandbox.asaas.com'],
        APP_VERSION: 'teste',
      }),
    ]);
    expect(fabricas.disponiveis()).toEqual(['asaas']);
    expect(fabricas.semCredenciais('asaas')).toBe(false);
  });
});

describe('ResolvedorProvedorPagamento com o Asaas', () => {
  it('credencial que a fábrica recusa (fora do formato) conta como sem integração', async () => {
    const asaas = integracao({ provedor: 'asaas', credenciais: { chaveApi: 'curta' } });
    const leitura = {
      ativa: () => Promise.resolve(asaas),
      doProvedor: () => Promise.resolve(asaas),
    } as unknown as IntegracoesLeitura;
    const resolvedor = new ResolvedorProvedorPagamento(
      leitura,
      new FabricasPagamento([
        new FabricaPagamentoAsaas({
          NODE_ENV: 'development',
          PERMITIR_ADAPTADORES_FALSOS: 'nao',
          API_URL_PUBLICA: undefined,
          IPS_WEBHOOK_ASAAS: [],
          ASAAS_URL_SANDBOX: 'https://sandbox.teste/v3',
          ASAAS_URL_PRODUCAO: 'https://producao.teste/v3',
          ASAAS_TIMEOUT_MS: 1_000,
          ASAAS_HOSTS_FATURA: ['sandbox.asaas.com'],
          APP_VERSION: 'teste',
        }),
      ]),
    );
    expect(await resolvedor.daLoja(LOJA)).toBeNull();
    expect(await resolvedor.daLoja(LOJA, 'asaas')).toBeNull();
  });
});
