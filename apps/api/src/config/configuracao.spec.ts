import { describe, expect, it } from 'vitest';
import { SEGREDO_WEBHOOK_FALSO } from '../../test/apoio/resend-falso.js';
import {
  carregarConfiguracao,
  adaptadoresFalsosPermitidos,
  simulacaoPagamentoLiberada,
  validarConfiguracaoDoServico,
} from './configuracao.js';

const BASE = {
  DATABASE_URL: 'postgres://app:x@banco:5432/ecommerce',
  REDIS_URL: 'redis://redis:6379',
};
const CHAVE_SEGREDOS_EXEMPLO = 'v1:ZGVzZW52b2x2aW1lbnRvLXNvbWVudGUtMzItYnl0ZXM=';
const CHAVE_HMAC_EXEMPLO = 'ZGVzZW52b2x2aW1lbnRvLWhtYWMtc29tZW50ZS0zMmI=';

describe('carregarConfiguracao: chaves de exemplo', () => {
  it('recusa o segredo do webhook do servidor falso (demo:resend) em produção', () => {
    const carregar = (NODE_ENV: string) =>
      carregarConfiguracao({ ...BASE, NODE_ENV, RESEND_SEGREDO_WEBHOOK: SEGREDO_WEBHOOK_FALSO });
    expect(() => carregar('production')).toThrow(
      /RESEND_SEGREDO_WEBHOOK: chave de exemplo em produção/,
    );
    expect(() => carregar('development')).not.toThrow();
  });

  it('recusa as chaves dos exemplos em produção, sem mostrar o valor', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        CHAVE_SEGREDOS: CHAVE_SEGREDOS_EXEMPLO,
        CHAVE_HMAC: CHAVE_HMAC_EXEMPLO,
      }),
    ).toThrow(/CHAVE_SEGREDOS: chave de exemplo em produção; CHAVE_HMAC/);
    try {
      carregarConfiguracao({ ...BASE, NODE_ENV: 'production', CHAVE_HMAC: CHAVE_HMAC_EXEMPLO });
    } catch (erro) {
      expect((erro as Error).message).not.toContain(CHAVE_HMAC_EXEMPLO);
    }
  });

  it('aceita as chaves dos exemplos em desenvolvimento', () => {
    const configuracao = carregarConfiguracao({
      ...BASE,
      NODE_ENV: 'development',
      CHAVE_SEGREDOS: CHAVE_SEGREDOS_EXEMPLO,
      CHAVE_HMAC: CHAVE_HMAC_EXEMPLO,
    });
    expect(configuracao.CHAVE_HMAC).toBe(CHAVE_HMAC_EXEMPLO);
  });
});

describe('carregarConfiguracao: vitrine em produção', () => {
  const CHAVE_A = 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=';

  it('recusa a CHAVE_VITRINE igual a outra chave, sem mostrar o valor', () => {
    let mensagem = '';
    try {
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        CHAVE_SEGREDOS: `v1:${CHAVE_A}`,
        CHAVE_VITRINE: CHAVE_A,
      });
    } catch (erro) {
      mensagem = (erro as Error).message;
    }
    expect(mensagem).toContain('CHAVE_VITRINE: igual a CHAVE_SEGREDOS');
    expect(mensagem).not.toContain(CHAVE_A);
  });

  it('recusa origem de loja no CORS', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        DOMINIO_LOJAS: 'lojas.exemplo.com',
        CORS_ORIGINS: 'https://painel.exemplo.com,https://aurora.lojas.exemplo.com',
      }),
    ).toThrow(/CORS_ORIGINS: origem de loja não pode ter CORS/);
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        DOMINIO_LOJAS: 'lojas.exemplo.com',
        MASTER_ORIGINS: 'https://aurora.lojas.exemplo.com',
      }),
    ).toThrow(/MASTER_ORIGINS: origem de loja não pode ter CORS/);
  });

  it.each(['https://master.exemplo.com/', 'https://Master.exemplo.com', '*', 'master.exemplo.com'])(
    'recusa origem fora do formato do navegador: %s',
    (origem) => {
      expect(() =>
        carregarConfiguracao({
          ...BASE,
          NODE_ENV: 'production',
          DOMINIO_LOJAS: 'lojas.exemplo.com',
          MASTER_ORIGINS: origem,
        }),
      ).toThrow(/MASTER_ORIGINS\.0: use só a origem/);
    },
  );

  it('recusa a mesma origem no painel e no Master, em qualquer ambiente', () => {
    const carregar = (MASTER_ORIGINS: string) =>
      carregarConfiguracao({
        ...BASE,
        CORS_ORIGINS: 'http://a.teste,http://b.teste',
        MASTER_ORIGINS,
      });
    expect(() => carregar('http://c.teste,http://b.teste')).toThrow(
      /MASTER_ORIGINS: origem repetida em CORS_ORIGINS/,
    );
    expect(carregar('http://c.teste').MASTER_ORIGINS).toEqual(['http://c.teste']);
  });
});

describe('carregarConfiguracao: adaptadores falsos', () => {
  it('recusa o verificador humano falso em produção, a não ser com a liberação explícita', () => {
    expect(() => carregarConfiguracao({ ...BASE, NODE_ENV: 'production' })).toThrow(
      /VERIFICADOR_HUMANO: adaptador de teste em produção/,
    );
    let mensagem = '';
    try {
      carregarConfiguracao({ ...BASE, NODE_ENV: 'production', PERMITIR_ADAPTADORES_FALSOS: 'sim' });
    } catch (erro) {
      mensagem = (erro as Error).message;
    }
    expect(mensagem).not.toContain('VERIFICADOR_HUMANO');
    expect(carregarConfiguracao({ ...BASE, NODE_ENV: 'development' }).VERIFICADOR_HUMANO).toBe(
      'falso',
    );
  });

  it('com o Turnstile, a produção recusa as chaves de teste (sem a liberação) e http', () => {
    const SECRETA = '1x0000000000000000000000000000000AA';
    const erroCom = (extra: Record<string, string>) => {
      try {
        carregarConfiguracao({
          ...BASE,
          NODE_ENV: 'production',
          VERIFICADOR_HUMANO: 'turnstile',
          ...extra,
        });
        return '';
      } catch (erro) {
        return (erro as Error).message;
      }
    };
    const deTeste = {
      TURNSTILE_CHAVE_SITE: '1x00000000000000000000AA',
      TURNSTILE_CHAVE_SECRETA: SECRETA,
    };
    const recusado = erroCom({ ...deTeste, TURNSTILE_URL: 'http://falso/siteverify' });
    expect(recusado).toContain('TURNSTILE_CHAVE_SITE: chave de teste em produção');
    expect(recusado).toContain('TURNSTILE_CHAVE_SECRETA: chave de teste em produção');
    expect(recusado).toContain('TURNSTILE_URL: use https em produção');
    expect(recusado).not.toContain('VERIFICADOR_HUMANO');
    expect(recusado).not.toContain(SECRETA);
    expect(erroCom({ ...deTeste, PERMITIR_ADAPTADORES_FALSOS: 'sim' })).not.toContain('TURNSTILE');
    expect(
      erroCom({
        TURNSTILE_CHAVE_SITE: '0x4AAAAAAAreal',
        TURNSTILE_CHAVE_SECRETA: '0x4AAAAAAAreal-secreta',
      }),
    ).not.toContain('TURNSTILE');
  });

  it('adaptadores falsos (o pagamento falso das integrações) só fora de produção ou com a liberação', () => {
    expect(
      adaptadoresFalsosPermitidos({ NODE_ENV: 'development', PERMITIR_ADAPTADORES_FALSOS: 'nao' }),
    ).toBe(true);
    expect(
      adaptadoresFalsosPermitidos({ NODE_ENV: 'test', PERMITIR_ADAPTADORES_FALSOS: 'nao' }),
    ).toBe(true);
    expect(
      adaptadoresFalsosPermitidos({ NODE_ENV: 'production', PERMITIR_ADAPTADORES_FALSOS: 'nao' }),
    ).toBe(false);
    expect(
      adaptadoresFalsosPermitidos({ NODE_ENV: 'production', PERMITIR_ADAPTADORES_FALSOS: 'sim' }),
    ).toBe(true);
  });
});

describe('carregarConfiguracao: armazenamento', () => {
  it('em produção exige o armazenamento e a URL pública das imagens, sem mostrar valores', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        ARMAZENAMENTO_CHAVE_SECRETA: 'segredo-1234',
      }),
    ).toThrow(/ARMAZENAMENTO_ENDPOINT: obrigatória em produção/);
    try {
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        ARMAZENAMENTO_CHAVE_SECRETA: 'segredo-1234',
      });
    } catch (erro) {
      expect((erro as Error).message).not.toContain('segredo-1234');
    }
  });

  it('fora de produção, o armazenamento é opcional', () => {
    expect(
      carregarConfiguracao({ ...BASE, NODE_ENV: 'development' }).ARMAZENAMENTO_BUCKET,
    ).toBeUndefined();
  });
});

describe('validarConfiguracaoDoServico: webhook do pagamento falso', () => {
  const dev = (extra: Record<string, string> = {}) =>
    carregarConfiguracao({
      ...BASE,
      NODE_ENV: 'development',
      CHAVE_SEGREDOS: CHAVE_SEGREDOS_EXEMPLO,
      PAINEL_URL: 'https://painel.exemplo',
      ...extra,
    });

  it('API e worker exigem CHAVE_SEGREDOS (credenciais das integrações)', () => {
    const semChave = carregarConfiguracao({ ...BASE, NODE_ENV: 'development' });
    expect(() => validarConfiguracaoDoServico(semChave, 'api')).toThrow(
      /CHAVE_SEGREDOS: obrigatória no api/,
    );
    expect(() => validarConfiguracaoDoServico(semChave, 'worker')).toThrow(
      /CHAVE_SEGREDOS: obrigatória no worker/,
    );
  });

  it('em produção, sem os falsos, o worker não exige o endereço da API', () => {
    const producao = {
      NODE_ENV: 'production',
      PERMITIR_ADAPTADORES_FALSOS: 'nao',
    } as const;
    const email = {
      EMAIL_PROVEDOR: 'resend',
      EMAIL_REMETENTE: 'a@b.com',
      EMAIL_NOME_PLATAFORMA: 'Plataforma',
      RESEND_CHAVE_API: 're_123456789',
    };
    const config = { ...dev(email), ...producao };
    expect(() => validarConfiguracaoDoServico(config, 'worker')).not.toThrow();
  });

  it('o worker com o falso exige API_URL_INTERNA e CHAVE_HMAC, sem mostrar valores', () => {
    expect(() => validarConfiguracaoDoServico(dev(), 'worker')).toThrow(
      /API_URL_INTERNA: obrigatória no worker; CHAVE_HMAC: obrigatória no worker/,
    );
    expect(() =>
      validarConfiguracaoDoServico(dev({ CHAVE_HMAC: CHAVE_HMAC_EXEMPLO }), 'worker'),
    ).toThrow(/API_URL_INTERNA/);
    const ok = dev({ CHAVE_HMAC: CHAVE_HMAC_EXEMPLO, API_URL_INTERNA: 'http://api:3000' });
    expect(validarConfiguracaoDoServico(ok, 'worker').API_URL_INTERNA).toBe('http://api:3000');
  });

  it('a API não precisa de API_URL_INTERNA', () => {
    expect(() => validarConfiguracaoDoServico(dev(), 'api')).not.toThrow();
  });

  it('com o Turnstile, só a API exige as chaves e o domínio das lojas (vazio vale ausente)', () => {
    const semChaves = dev({
      VERIFICADOR_HUMANO: 'turnstile',
      TURNSTILE_CHAVE_SITE: '',
      TURNSTILE_CHAVE_SECRETA: '',
      CHAVE_HMAC: CHAVE_HMAC_EXEMPLO,
      API_URL_INTERNA: 'http://api:3000',
    });
    expect(() => validarConfiguracaoDoServico(semChaves, 'api')).toThrow(
      /TURNSTILE_CHAVE_SITE: .*TURNSTILE_CHAVE_SECRETA: .*DOMINIO_LOJAS: obrigatória no api/,
    );
    expect(() => validarConfiguracaoDoServico(semChaves, 'worker')).not.toThrow();
    const completa = dev({
      VERIFICADOR_HUMANO: 'turnstile',
      TURNSTILE_CHAVE_SITE: '1x00000000000000000000AA',
      TURNSTILE_CHAVE_SECRETA: '1x0000000000000000000000000000000AA',
      DOMINIO_LOJAS: 'lojas.teste',
    });
    expect(() => validarConfiguracaoDoServico(completa, 'api')).not.toThrow();
  });

  it('API_URL_INTERNA só aceita http(s)', () => {
    expect(() => dev({ API_URL_INTERNA: 'ftp://api' })).toThrow(/API_URL_INTERNA/);
  });
});

describe('simulacaoPagamentoLiberada', () => {
  it('fora de produção sempre; em produção só com PERMITIR_SIMULAR_PAGAMENTO=sim', () => {
    expect(
      simulacaoPagamentoLiberada({ NODE_ENV: 'development', PERMITIR_SIMULAR_PAGAMENTO: 'nao' }),
    ).toBe(true);
    expect(
      simulacaoPagamentoLiberada({ NODE_ENV: 'production', PERMITIR_SIMULAR_PAGAMENTO: 'nao' }),
    ).toBe(false);
    expect(
      simulacaoPagamentoLiberada({ NODE_ENV: 'production', PERMITIR_SIMULAR_PAGAMENTO: 'sim' }),
    ).toBe(true);
    // O padrão é não liberar.
    expect(carregarConfiguracao({ ...BASE }).PERMITIR_SIMULAR_PAGAMENTO).toBe('nao');
  });
});

describe('expiração dos pedidos', () => {
  it('ligada por padrão, a cada 60 s, em lotes de 200; intervalo e lote com limites', () => {
    const config = carregarConfiguracao({ ...BASE });
    expect(config).toMatchObject({
      EXPIRACAO_LIGADA: 'sim',
      EXPIRACAO_INTERVALO_MS: 60_000,
      EXPIRACAO_LOTE: 200,
    });
    expect(() => carregarConfiguracao({ ...BASE, EXPIRACAO_INTERVALO_MS: '10' })).toThrow(
      /EXPIRACAO_INTERVALO_MS/,
    );
    expect(() => carregarConfiguracao({ ...BASE, EXPIRACAO_LOTE: '5000' })).toThrow(
      /EXPIRACAO_LOTE/,
    );
    expect(() => carregarConfiguracao({ ...BASE, EXPIRACAO_LIGADA: 'talvez' })).toThrow(
      /EXPIRACAO_LIGADA/,
    );
  });
});

describe('carregarConfiguracao: Asaas', () => {
  it('padrões da documentação oficial e timeout de 10 s', () => {
    const config = carregarConfiguracao({ ...BASE });
    expect(config.ASAAS_URL_SANDBOX).toBe('https://api-sandbox.asaas.com/v3');
    expect(config.ASAAS_URL_PRODUCAO).toBe('https://api.asaas.com/v3');
    expect(config.ASAAS_TIMEOUT_MS).toBe(10_000);
    expect(config.API_URL_PUBLICA).toBeUndefined();
    expect(config.IPS_WEBHOOK_ASAAS).toEqual([
      '52.67.12.206',
      '18.230.8.159',
      '54.94.136.112',
      '54.94.183.101',
    ]);
  });

  it('API_URL_PUBLICA: obrigatória e https em produção (http só com os falsos), sem barra no fim', () => {
    const producao = { ...BASE, NODE_ENV: 'production' };
    expect(() => carregarConfiguracao(producao)).toThrow(
      /API_URL_PUBLICA: obrigatória em produção/,
    );
    expect(() =>
      carregarConfiguracao({ ...producao, API_URL_PUBLICA: 'http://api.exemplo.com' }),
    ).toThrow(/API_URL_PUBLICA: use https em produção/);
    expect(() =>
      carregarConfiguracao({
        ...producao,
        API_URL_PUBLICA: 'http://api.localhost:8080',
        PERMITIR_ADAPTADORES_FALSOS: 'sim',
      }),
    ).not.toThrow(/API_URL_PUBLICA/);
    expect(() =>
      carregarConfiguracao({ ...producao, API_URL_PUBLICA: 'https://api.exemplo.com' }),
    ).not.toThrow(/API_URL_PUBLICA/);
    expect(() =>
      carregarConfiguracao({ ...BASE, API_URL_PUBLICA: 'https://api.exemplo.com/' }),
    ).toThrow(/API_URL_PUBLICA: sem barra no fim/);
    expect(() => carregarConfiguracao({ ...BASE, API_URL_PUBLICA: 'ftp://api' })).toThrow(
      /API_URL_PUBLICA/,
    );
  });

  it('IPS_WEBHOOK_ASAAS: lista de IPs; recusa item inválido', () => {
    expect(
      carregarConfiguracao({ ...BASE, IPS_WEBHOOK_ASAAS: ' 203.0.113.1 , 2001:db8::1 ' })
        .IPS_WEBHOOK_ASAAS,
    ).toEqual(['203.0.113.1', '2001:db8::1']);
    for (const invalido of ['203.0.113.300', '203.0.113.0/24', 'asaas.com']) {
      expect(() => carregarConfiguracao({ ...BASE, IPS_WEBHOOK_ASAAS: invalido })).toThrow(
        /IPS_WEBHOOK_ASAAS/,
      );
    }
  });

  it('em produção, só https (a chave do lojista vai no cabeçalho)', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        ASAAS_URL_PRODUCAO: 'http://asaas.interno/v3',
      }),
    ).toThrow(/ASAAS_URL_PRODUCAO: use https em produção/);
    expect(
      carregarConfiguracao({ ...BASE, ASAAS_URL_SANDBOX: 'http://127.0.0.1:4000/v3' })
        .ASAAS_URL_SANDBOX,
    ).toBe('http://127.0.0.1:4000/v3');
    expect(() => carregarConfiguracao({ ...BASE, ASAAS_TIMEOUT_MS: '100' })).toThrow(
      /ASAAS_TIMEOUT_MS/,
    );
  });
});

describe('Melhor Envio (etapa 5, fatia 8a)', () => {
  const APLICATIVO = {
    MELHOR_ENVIO_CLIENT_ID_SANDBOX: '123',
    MELHOR_ENVIO_CLIENT_SECRET_SANDBOX: 'segredo-do-aplicativo',
    MELHOR_ENVIO_CONTATO: 'contato@plataforma.exemplo',
    PAINEL_URL: 'http://painel.exemplo',
  };
  const validar = (extra: Record<string, string>) =>
    validarConfiguracaoDoServico(
      carregarConfiguracao({ ...BASE, CHAVE_SEGREDOS: CHAVE_SEGREDOS_EXEMPLO, ...extra }),
      'api',
    );

  it('é opcional: sem aplicativo (ou com as variáveis vazias do compose) a API sobe', () => {
    expect(() => validar({})).not.toThrow();
    expect(() =>
      validar({ MELHOR_ENVIO_CLIENT_ID_SANDBOX: '', MELHOR_ENVIO_CONTATO: '' }),
    ).not.toThrow();
    expect(() => validar(APLICATIVO)).not.toThrow();
  });

  it.each([
    'MELHOR_ENVIO_CLIENT_ID_SANDBOX',
    'MELHOR_ENVIO_CLIENT_SECRET_SANDBOX',
    'MELHOR_ENVIO_CONTATO',
    'PAINEL_URL',
  ])('aplicativo pela metade, sem %s, não sobe', (nome) => {
    const resto = Object.entries(APLICATIVO).filter(([chave]) => chave !== nome);
    expect(() => validar(Object.fromEntries(resto))).toThrow(
      new RegExp(`${nome}: obrigatória no api`),
    );
  });

  it('em produção exige https no provedor e no painel', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        MELHOR_ENVIO_URL_PRODUCAO: 'http://melhorenvio.exemplo',
        MELHOR_ENVIO_CLIENT_ID_PRODUCAO: '1',
        PAINEL_URL: 'http://painel.exemplo',
      }),
    ).toThrow(
      /MELHOR_ENVIO_URL_PRODUCAO: use https em produção.*PAINEL_URL: use https em produção/,
    );
  });

  it('renovação ligada por padrão às 3 h; cron inválido é recusado', () => {
    expect(carregarConfiguracao({ ...BASE })).toMatchObject({
      RENOVACAO_FRETE_LIGADA: 'sim',
      RENOVACAO_FRETE_CRON: '0 3 * * *',
    });
    expect(() => carregarConfiguracao({ ...BASE, RENOVACAO_FRETE_CRON: 'sempre' })).toThrow(
      /RENOVACAO_FRETE_CRON/,
    );
  });
});

describe('e-mail transacional (etapa 6, fatia 1)', () => {
  const RESEND = {
    EMAIL_PROVEDOR: 'resend',
    EMAIL_REMETENTE: 'pedidos@plataforma.com.br',
    EMAIL_NOME_PLATAFORMA: 'Plataforma',
    RESEND_CHAVE_API: 're_chave-secreta-123',
  };
  const dev = (extra: Record<string, string> = {}) =>
    carregarConfiguracao({
      ...BASE,
      NODE_ENV: 'development',
      CHAVE_SEGREDOS: CHAVE_SEGREDOS_EXEMPLO,
      CHAVE_HMAC: CHAVE_HMAC_EXEMPLO,
      API_URL_INTERNA: 'http://api:3000',
      PAINEL_URL: 'https://painel.exemplo',
      ...extra,
    });
  const emProducao = (extra: Record<string, string>, permitirFalsos: 'sim' | 'nao' = 'nao') => ({
    ...dev(extra),
    NODE_ENV: 'production' as const,
    PERMITIR_ADAPTADORES_FALSOS: permitirFalsos,
  });

  it('falso e ligado por padrão; a API sobe sem as variáveis, também em produção', () => {
    const config = dev({ EMAIL_REMETENTE: '', RESEND_CHAVE_API: '' });
    expect(config).toMatchObject({
      EMAIL_PROVEDOR: 'falso',
      EMAILS_LIGADOS: 'sim',
      RESEND_URL: 'https://api.resend.com',
    });
    expect(() => validarConfiguracaoDoServico(config, 'worker')).not.toThrow();
    expect(() => validarConfiguracaoDoServico(emProducao({}), 'api')).not.toThrow();
  });

  it('em produção, o worker recusa o falso, a não ser com a liberação explícita', () => {
    expect(() => validarConfiguracaoDoServico(emProducao({}), 'worker')).toThrow(
      /EMAIL_PROVEDOR: adaptador de teste em produção/,
    );
    expect(() => validarConfiguracaoDoServico(emProducao({}, 'sim'), 'worker')).not.toThrow();
  });

  it('com o Resend, só o worker exige a chave e o remetente; em produção, também https', () => {
    const vazia = dev({ EMAIL_PROVEDOR: 'resend' });
    expect(() => validarConfiguracaoDoServico(vazia, 'worker')).toThrow(
      /RESEND_CHAVE_API: obrigatória no worker; EMAIL_REMETENTE: obrigatória no worker; EMAIL_NOME_PLATAFORMA: obrigatória no worker/,
    );
    expect(() => validarConfiguracaoDoServico(vazia, 'api')).not.toThrow();
    expect(() => validarConfiguracaoDoServico(emProducao(RESEND), 'worker')).not.toThrow();
    const http = { ...RESEND, RESEND_URL: 'http://localhost:3997' };
    expect(() => validarConfiguracaoDoServico(dev(http), 'worker')).not.toThrow();
    let mensagem = '';
    try {
      validarConfiguracaoDoServico(emProducao(http), 'worker');
    } catch (erro) {
      mensagem = (erro as Error).message;
    }
    expect(mensagem).toContain('RESEND_URL: use https em produção');
    expect(mensagem).not.toContain(RESEND.RESEND_CHAVE_API);
  });

  it('os links do lojista: o worker exige PAINEL_URL e, com o Resend em produção, https', () => {
    const semPainel = { ...dev(), PAINEL_URL: undefined };
    expect(() => validarConfiguracaoDoServico(semPainel, 'worker')).toThrow(
      /PAINEL_URL: obrigatória no worker/,
    );
    expect(() => validarConfiguracaoDoServico(semPainel, 'api')).not.toThrow();
    const http = { ...RESEND, PAINEL_URL: 'http://painel.exemplo' };
    expect(() => validarConfiguracaoDoServico(emProducao(http), 'worker')).toThrow(
      /PAINEL_URL: use https em produção/,
    );
    expect(() => validarConfiguracaoDoServico(dev(http), 'worker')).not.toThrow();
  });

  it('o remetente é só o endereço, e a URL não termina em barra', () => {
    expect(() => dev({ EMAIL_REMETENTE: 'Loja <a@b.com>' })).toThrow(/EMAIL_REMETENTE/);
    expect(() => dev({ RESEND_URL: 'https://api.resend.com/' })).toThrow(/RESEND_URL/);
  });

  it('o segredo do webhook é opcional e só aceita whsec_<base64>, sem aparecer no erro', () => {
    const segredo = `whsec_${Buffer.alloc(24, 'a').toString('base64')}`;
    expect(dev({ RESEND_SEGREDO_WEBHOOK: '' }).RESEND_SEGREDO_WEBHOOK).toBeUndefined();
    expect(dev({ RESEND_SEGREDO_WEBHOOK: segredo }).RESEND_SEGREDO_WEBHOOK).toBe(segredo);
    for (const errado of [segredo.slice(6), 'whsec_', 'whsec_curto', `${segredo} %`]) {
      let mensagem = '';
      try {
        dev({ RESEND_SEGREDO_WEBHOOK: errado });
      } catch (erro) {
        mensagem = (erro as Error).message;
      }
      expect(mensagem).toContain('RESEND_SEGREDO_WEBHOOK');
      expect(mensagem).not.toContain(segredo.slice(6));
    }
  });
});

describe('conciliação com os provedores (etapa 5, fatia 6a)', () => {
  it('ligada por padrão às 4 h, janela de 30 dias e até 50 páginas; valores com limites', () => {
    expect(carregarConfiguracao({ ...BASE })).toMatchObject({
      CONCILIACAO_LIGADA: 'sim',
      CONCILIACAO_CRON: '0 4 * * *',
      CONCILIACAO_JANELA_DIAS: 30,
      CONCILIACAO_MAX_PAGINAS: 50,
    });
    expect(carregarConfiguracao({ ...BASE, CONCILIACAO_CRON: '30 3 * * 1-5' })).toMatchObject({
      CONCILIACAO_CRON: '30 3 * * 1-5',
    });
    expect(() => carregarConfiguracao({ ...BASE, CONCILIACAO_CRON: 'todo dia' })).toThrow(
      /CONCILIACAO_CRON/,
    );
    expect(() => carregarConfiguracao({ ...BASE, CONCILIACAO_JANELA_DIAS: '91' })).toThrow(
      /CONCILIACAO_JANELA_DIAS/,
    );
    expect(() => carregarConfiguracao({ ...BASE, CONCILIACAO_MAX_PAGINAS: '0' })).toThrow(
      /CONCILIACAO_MAX_PAGINAS/,
    );
  });
});
