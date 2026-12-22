import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CredenciaisIlegiveisError } from '../../integracoes/credenciais.js';
import type {
  IntegracaoParaAdaptador,
  IntegracoesLeitura,
} from '../../integracoes/integracoes.leitura.js';
import { type FabricaProvedorFrete, FabricasFrete } from '../fabricas-frete.js';
import { FreteFixoFalso } from '../frete-fixo-falso.js';
import { FabricaFreteMelhorEnvio, PERMISSOES } from '../melhor-envio/fabrica-frete-melhor-envio.js';
import type { ProvedorFrete } from '../provedor-frete.js';
import { ResolvedorProvedorFrete } from '../resolvedor-provedor-frete.js';

const LOJA = '11111111-1111-4111-8111-111111111111';
const CREDENCIAIS = { accessToken: 'acesso', refreshToken: 'renovacao' };

function integracao(extra: Partial<IntegracaoParaAdaptador> = {}): IntegracaoParaAdaptador {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: LOJA,
    categoria: 'frete',
    provedor: 'falso',
    ambiente: 'sandbox',
    ativa: true,
    credenciais: null,
    atualizadoEm: new Date(),
    ...extra,
  };
}

type Config = ConstructorParameters<typeof FabricaFreteMelhorEnvio>[0];

const melhorEnvio = (extra: Partial<Config> = {}) =>
  new FabricaFreteMelhorEnvio({
    NODE_ENV: 'test',
    PERMITIR_ADAPTADORES_FALSOS: 'nao',
    APP_VERSION: '1.0.0',
    PAINEL_URL: 'https://painel.exemplo/',
    MELHOR_ENVIO_URL_SANDBOX: 'https://sandbox.provedor.exemplo',
    MELHOR_ENVIO_URL_PRODUCAO: 'https://provedor.exemplo/',
    MELHOR_ENVIO_CLIENT_ID_SANDBOX: '1',
    MELHOR_ENVIO_CLIENT_SECRET_SANDBOX: 'segredo-sandbox',
    MELHOR_ENVIO_CLIENT_ID_PRODUCAO: '2',
    MELHOR_ENVIO_CLIENT_SECRET_PRODUCAO: 'segredo-producao',
    MELHOR_ENVIO_CONTATO: 'contato@plataforma.exemplo',
    MELHOR_ENVIO_TIMEOUT_MS: 3000,
    ...extra,
  });

describe('FabricaFreteMelhorEnvio', () => {
  it('sem aplicativo, contato ou painel não aparece; com um ambiente, sim', () => {
    const semProducao = { MELHOR_ENVIO_CLIENT_ID_PRODUCAO: undefined };
    expect(melhorEnvio().disponivel).toBe(true);
    expect(melhorEnvio(semProducao).disponivel).toBe(true);
    expect(melhorEnvio(semProducao).ambientePermitido('producao')).toBe(false);
    for (const falta of [
      { ...semProducao, MELHOR_ENVIO_CLIENT_SECRET_SANDBOX: undefined },
      { MELHOR_ENVIO_CONTATO: undefined },
      { PAINEL_URL: undefined },
    ]) {
      expect(melhorEnvio(falta).disponivel).toBe(false);
    }
  });

  it('em produção o sandbox só vale com os falsos liberados', () => {
    const producao = melhorEnvio({ NODE_ENV: 'production' });
    expect(producao.ambientePermitido('sandbox')).toBe(false);
    expect(producao.ambientePermitido('producao')).toBe(true);
    expect(producao.urlAutorizacao('sandbox', 'x')).toBeNull();
    const local = melhorEnvio({ NODE_ENV: 'production', PERMITIR_ADAPTADORES_FALSOS: 'sim' });
    expect(local.ambientePermitido('sandbox')).toBe(true);
  });

  it('a URL de autorização tem o aplicativo do ambiente, o retorno e as permissões; nunca o segredo', () => {
    const url = new URL(melhorEnvio().urlAutorizacao('producao', 'estado')!);
    expect(`${url.origin}${url.pathname}`).toBe('https://provedor.exemplo/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '2',
      redirect_uri: 'https://painel.exemplo/integracoes/melhor-envio/retorno',
      response_type: 'code',
      state: 'estado',
      scope: PERMISSOES.join(' '),
    });
  });

  it('credencial fora do formato: ilegível', () => {
    const fabrica = melhorEnvio();
    expect(fabrica.montar(integracao({ credenciais: CREDENCIAIS })).nome).toBe('melhor_envio');
    for (const credenciais of [null, { accessToken: 'a' }, { ...CREDENCIAIS, accessToken: 'a b' }])
      expect(() => fabrica.montar(integracao({ credenciais }))).toThrow(CredenciaisIlegiveisError);
  });
});

describe('FabricasFrete e ResolvedorProvedorFrete', () => {
  const adaptador = { nome: 'melhor_envio' } as ProvedorFrete;
  const fabrica = (cotacaoDisponivel = true): FabricaProvedorFrete => ({
    nome: 'melhor_envio',
    disponivel: true,
    semCredenciais: false,
    cotacaoDisponivel,
    exigeRemetente: false,
    ambientePermitido: (ambiente) => ambiente === 'sandbox',
    montar: () => adaptador,
  });
  const resolver = (
    ativa: IntegracaoParaAdaptador | null | Error,
    fabricas: FabricaProvedorFrete[] = [fabrica()],
  ) =>
    new ResolvedorProvedorFrete(
      {
        ativa: (_loja: string, categoria: string) => {
          expect(categoria).toBe('frete');
          return ativa instanceof Error ? Promise.reject(ativa) : Promise.resolve(ativa);
        },
      } as unknown as IntegracoesLeitura,
      new FabricasFrete(fabricas),
    ).daLoja(LOJA);

  it('a integração ativa da loja, se o adaptador cota', async () => {
    const ativa = integracao({ provedor: 'melhor_envio' });
    expect(await resolver(ativa)).toEqual({ adaptador, integracaoId: ativa.id });
    expect(await resolver(ativa, [fabrica(false)])).toBeNull();
  });

  it('sem integração, ambiente que não vale, provedor indisponível ou credencial ilegível: null', async () => {
    const semFalso = new FreteFixoFalso({
      NODE_ENV: 'production',
      PERMITIR_ADAPTADORES_FALSOS: 'nao',
      FRETE_FIXO_CENTAVOS: 1,
    });
    expect(await resolver(null)).toBeNull();
    expect(
      await resolver(integracao({ provedor: 'melhor_envio', ambiente: 'producao' })),
    ).toBeNull();
    expect(await resolver(integracao(), [semFalso])).toBeNull();
    expect(await resolver(new CredenciaisIlegiveisError())).toBeNull();
    await expect(resolver(new Error('banco'))).rejects.toThrow('banco');
  });

  it('uma integração de pagamento nunca monta um frete', () => {
    const fabricas = new FabricasFrete([fabrica()]);
    expect(
      fabricas.montar(integracao({ categoria: 'pagamento', provedor: 'melhor_envio' })),
    ).toBeNull();
    expect(fabricas.disponiveis()).toEqual(['melhor_envio']);
  });
});

describe('assinatura do webhook do Melhor Envio', () => {
  const corpo = Buffer.from('{"event":"order.posted"}');
  const assinar = (segredo: string, formato: 'base64' | 'hex' = 'base64') =>
    createHmac('sha256', segredo).update(corpo).digest(formato);

  it('aceita o segredo de cada ambiente que vale aqui, só em base64 e sobre o mesmo corpo', () => {
    const fabrica = melhorEnvio();
    expect(fabrica.assinaturaValida(assinar('segredo-producao'), corpo)).toBe(true);
    expect(fabrica.assinaturaValida(assinar('segredo-sandbox'), corpo)).toBe(true);
    for (const errada of [
      assinar('outro'),
      assinar('segredo-producao', 'hex'),
      assinar('segredo-producao').slice(0, -1),
      Buffer.from('curta').toString('base64'),
      '',
      undefined,
      [assinar('segredo-producao')],
    ]) {
      expect(fabrica.assinaturaValida(errada, corpo), String(errada)).toBe(false);
    }
    expect(fabrica.assinaturaValida(assinar('segredo-producao'), Buffer.from('{}'))).toBe(false);
  });

  it('em produção, o segredo do sandbox não vale', () => {
    const fabrica = melhorEnvio({ NODE_ENV: 'production' });
    expect(fabrica.assinaturaValida(assinar('segredo-sandbox'), corpo)).toBe(false);
    expect(fabrica.assinaturaValida(assinar('segredo-producao'), corpo)).toBe(true);
  });
});
