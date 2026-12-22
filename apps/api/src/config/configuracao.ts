import { z } from 'zod';
import { FORMATO_CHAVE_VITRINE, verificacaoVitrineSchema } from '@ecommerce/contratos';
import {
  chaveSecretaDeTeste,
  chaveSiteDeTeste,
} from '../modules/verificacao-humana/chaves-teste-turnstile.js';

const listaSeparadaPorVirgula = z.string().transform((valor) =>
  valor
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);

/** Escrita de outra forma (barra no fim, maiúsculas, `*`), a origem nunca casaria com a do navegador. */
const listaDeOrigens = listaSeparadaPorVirgula.pipe(
  z.array(
    z.string().refine((valor) => /^https?:/.test(valor) && URL.parse(valor)?.origin === valor, {
      message: 'use só a origem, como https://painel.exemplo.com',
    }),
  ),
);

/** Variável vazia (`NOME=` no compose) vale como ausente. */
const opcionalVazia = <T extends z.ZodType>(schema: T) =>
  z.preprocess((valor) => (valor === '' ? undefined : valor), schema.optional());

/**
 * Proxies confiáveis para X-Forwarded-For (IP do cliente na auditoria e nos limites):
 * vazio ou "false" = nenhum (usa o IP da conexão); um número = saltos; ou uma lista de IPs,
 * faixas CIDR e nomes do proxy-addr (loopback, linklocal, uniquelocal), separados por vírgula.
 * Nunca "true": confiar em qualquer origem permite forjar o IP.
 */
const trustProxy = z
  .string()
  .trim()
  .transform((valor, ctx): false | number | string[] => {
    if (valor === '' || valor === 'false') return false;
    if (/^\d+$/.test(valor)) return Number(valor);
    if (valor === 'true') {
      ctx.addIssue({ code: 'custom', message: 'use uma lista de proxies ou o número de saltos' });
      return z.NEVER;
    }
    return valor
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  });

/**
 * Toda configuração vem de variáveis de ambiente (nada de endereço fixo no código).
 * A aplicação não sobe se alguma variável obrigatória faltar ou for inválida.
 */
export const configuracaoSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  APP_VERSION: z.string().min(1).default('dev'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Conexões por réplica. Total = réplicas × DB_POOL_MAX: dimensionar junto com o pooler. */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  /**
   * Papel "plataforma", usado só pelo módulo Master. Obrigatório na API, ausente no worker
   * (o worker não tem por que acessar o banco com esse papel).
   */
  PLATAFORMA_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  DB_POOL_PLATAFORMA_MAX: z.coerce.number().int().min(1).max(10).default(2),
  /**
   * Papel "login_lojista": o único que executa as funções de credencial do lojista. Obrigatório na
   * API, ausente no worker.
   */
  LOGIN_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  DB_POOL_LOGIN_MAX: z.coerce.number().int().min(1).max(10).default(2),
  /**
   * Papel "sistema": o publicador do outbox (lê os eventos de todas as lojas e só marca
   * publicado_em). Obrigatório no worker, ausente na API.
   */
  SISTEMA_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  DB_POOL_SISTEMA_MAX: z.coerce.number().int().min(1).max(5).default(2),
  /** Liga o laço do publicador do outbox no worker ("desligado" só para testes e manutenção). */
  OUTBOX_PUBLICADOR: z.enum(['ligado', 'desligado']).default('ligado'),
  /** Eventos por lote e pausa quando não há mais pendentes. */
  OUTBOX_LOTE: z.coerce.number().int().min(1).max(1_000).default(100),
  OUTBOX_INTERVALO_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  /**
   * Expiração dos pedidos no worker (fatia 5): "desligado" só para testes e manutenção (os e2e
   * chamam a varredura e os jobs direto). Intervalo da varredura e pedidos (ou cobranças) por lote.
   */
  EXPIRACAO_LIGADA: z.enum(['sim', 'nao']).default('sim'),
  EXPIRACAO_INTERVALO_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
  EXPIRACAO_LOTE: z.coerce.number().int().min(1).max(1_000).default(200),
  /**
   * Conciliação diária com os provedores de pagamento (etapa 5, fatia 6a), só no worker: "nao" só
   * para testes e manutenção (os e2e chamam direto). Horário (cron, fuso de São Paulo), janela de
   * cobranças listadas (dias de criação) e teto de páginas de 100 cobranças por loja e rodada.
   */
  CONCILIACAO_LIGADA: z.enum(['sim', 'nao']).default('sim'),
  CONCILIACAO_CRON: z
    .string()
    .regex(/^[0-9*,/-]+( [0-9*,/-]+){4}$/, { message: 'use um cron de 5 campos' })
    .default('0 4 * * *'),
  CONCILIACAO_JANELA_DIAS: z.coerce.number().int().min(1).max(90).default(30),
  CONCILIACAO_MAX_PAGINAS: z.coerce.number().int().min(1).max(500).default(50),
  /**
   * Renovação diária dos tokens de frete (etapa 5, fatia 8a), só no worker: "nao" só para testes e
   * manutenção. Horário em cron, fuso de São Paulo.
   */
  RENOVACAO_FRETE_LIGADA: z.enum(['sim', 'nao']).default('sim'),
  RENOVACAO_FRETE_CRON: z
    .string()
    .regex(/^[0-9*,/-]+( [0-9*,/-]+){4}$/, { message: 'use um cron de 5 campos' })
    .default('0 3 * * *'),
  /**
   * Chave do cofre de segredos (AES-256-GCM): "<versão>:<32 bytes em base64>", ex.: "v1:...".
   * Cifra o segredo do TOTP da equipe e as credenciais das integrações das lojas. Obrigatória na API
   * e no worker (que monta os adaptadores de pagamento). Troca pelo KMS quando a nuvem for decidida.
   */
  CHAVE_SEGREDOS: z
    .string()
    .regex(/^v\d+:[A-Za-z0-9+/]{43}=$/, { message: 'use "v1:" seguido de 32 bytes em base64' })
    .optional(),
  /** Chave do HMAC que esconde e-mail e IP nas chaves de limite do Redis (32 bytes em base64). */
  CHAVE_HMAC: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/, { message: 'use 32 bytes em base64' })
    .optional(),
  /**
   * Domínio sob o qual ficam os subdomínios das lojas (seção 7), sem esquema nem porta. Ex.:
   * lojas.exemplo.com.br (a loja "aurora" fica em aurora.lojas.exemplo.com.br) ou lojas.localhost.
   * Sem ele (ou sem CHAVE_VITRINE), as rotas /vitrine respondem 503. Obrigatório em produção.
   */
  DOMINIO_LOJAS: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?=.{1,200}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/, {
      message: 'use só o nome do domínio, sem esquema, porta ou caminho',
    })
    .optional(),
  /**
   * Chave do HMAC das chamadas da loja (BFF) para /vitrine (32 bytes em base64). Só na loja e na
   * API: com ela a API confia no Host e no IP do cliente que a loja repassa.
   */
  CHAVE_VITRINE: z
    .string()
    .regex(FORMATO_CHAVE_VITRINE, { message: 'use 32 bytes em base64' })
    .optional(),
  /** Valor do frete falso, que cada loja liga em Integrações onde os falsos valem. */
  FRETE_FIXO_CENTAVOS: z.coerce.number().int().min(0).max(1_000_000).default(2_000),
  /**
   * Melhor Envio (etapa 5, fatia 8a; docs/integracoes/melhor-envio.md): um aplicativo da plataforma
   * por ambiente, que cada lojista autoriza na própria conta. Sem o id e o segredo de um ambiente,
   * ele fica indisponível; sem nenhum, o Melhor Envio não aparece no painel. O contato (e-mail da
   * plataforma) vai no User-Agent, exigência do provedor. As URLs são só da origem.
   */
  MELHOR_ENVIO_URL_SANDBOX: z
    .url({ protocol: /^https?$/ })
    .default('https://sandbox.melhorenvio.com.br'),
  MELHOR_ENVIO_URL_PRODUCAO: z.url({ protocol: /^https?$/ }).default('https://melhorenvio.com.br'),
  MELHOR_ENVIO_CLIENT_ID_SANDBOX: opcionalVazia(z.string().regex(/^\d{1,12}$/)),
  MELHOR_ENVIO_CLIENT_SECRET_SANDBOX: opcionalVazia(z.string().trim().min(10).max(200)),
  MELHOR_ENVIO_CLIENT_ID_PRODUCAO: opcionalVazia(z.string().regex(/^\d{1,12}$/)),
  MELHOR_ENVIO_CLIENT_SECRET_PRODUCAO: opcionalVazia(z.string().trim().min(10).max(200)),
  MELHOR_ENVIO_CONTATO: opcionalVazia(z.email()),
  /** Tempo máximo de cada chamada. Menor que o limite da loja para a API (5 s). */
  MELHOR_ENVIO_TIMEOUT_MS: z.coerce.number().int().min(500).max(4_000).default(3_000),
  /** Desafio anti-robô do checkout. O falso (aprova tudo) a produção recusa. */
  VERIFICADOR_HUMANO: z.enum(['falso', 'turnstile']).default('falso'),
  /**
   * Turnstile da Cloudflare (etapa 5, fatia 7; docs/integracoes/turnstile.md). As duas chaves são
   * obrigatórias na API com VERIFICADOR_HUMANO=turnstile (validarConfiguracaoDoServico); o worker
   * não as recebe. A do site é pública. As chaves de teste da Cloudflare a produção recusa.
   */
  TURNSTILE_CHAVE_SITE: opcionalVazia(verificacaoVitrineSchema.shape.chaveSite),
  TURNSTILE_CHAVE_SECRETA: opcionalVazia(z.string().trim().min(10).max(200)),
  TURNSTILE_URL: z
    .url({ protocol: /^https?$/ })
    .default('https://challenges.cloudflare.com/turnstile/v0/siteverify'),
  /** Tempo máximo da conferência. Menor que o limite da loja para a API (5 s). */
  TURNSTILE_TIMEOUT_MS: z.coerce.number().int().min(500).max(4_000).default(3_000),
  /**
   * E-mail transacional (etapa 6, fatia 1; docs/integracoes/resend.md), só no worker, que é quem
   * exige a chave, o remetente e o nome da plataforma com EMAIL_PROVEDOR=resend e recusa o falso em produção
   * (validarConfiguracaoDoServico). EMAIL_REMETENTE é só o endereço, num domínio da plataforma: o
   * nome da loja entra na hora do envio. EMAILS_LIGADOS=nao não consome a fila (testes e manutenção).
   */
  EMAIL_PROVEDOR: z.enum(['falso', 'resend']).default('falso'),
  EMAIL_REMETENTE: opcionalVazia(z.email().max(254)),
  /** Nome da plataforma no remetente e no corpo dos e-mails ao lojista (convite; fatia 3a). */
  EMAIL_NOME_PLATAFORMA: opcionalVazia(z.string().trim().min(2).max(60)),
  RESEND_CHAVE_API: opcionalVazia(z.string().trim().min(10).max(200)),
  RESEND_URL: z
    .url({ protocol: /^https?$/ })
    .refine((valor) => !valor.endsWith('/'), 'sem barra no fim')
    .default('https://api.resend.com'),
  RESEND_TIMEOUT_MS: z.coerce.number().int().min(500).max(10_000).default(10_000),
  EMAILS_LIGADOS: z.enum(['sim', 'nao']).default('sim'),
  /**
   * Segredo do webhook do Resend (fatia 2c), só na API. Opcional: sem ele a rota responde 404 e o
   * painel não mostra devolução nem reclamação.
   */
  RESEND_SEGREDO_WEBHOOK: opcionalVazia(
    z
      .string()
      .trim()
      .regex(/^whsec_[A-Za-z0-9+/]{32,}={0,2}$/, 'use o formato whsec_<base64>'),
  ),
  /**
   * Endereço interno da API (rede privada; ex.: http://api:3000 no compose). Só o worker usa, para
   * enviar o webhook do pagamento falso depois de uma simulação. Obrigatório no worker onde os
   * adaptadores falsos valem (validarConfiguracaoDoServico).
   */
  API_URL_INTERNA: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * API do Asaas (etapa 5, fatia 3b), por ambiente da integração da loja. Os padrões são os da
   * documentação oficial; os testes apontam as duas para o servidor falso. Em produção, só https.
   */
  ASAAS_URL_SANDBOX: z.url({ protocol: /^https?$/ }).default('https://api-sandbox.asaas.com/v3'),
  ASAAS_URL_PRODUCAO: z.url({ protocol: /^https?$/ }).default('https://api.asaas.com/v3'),
  /**
   * Hosts aceitos na página de pagamento (`invoiceUrl`) que o Asaas devolve na cobrança com cartão
   * (etapa 5, fatia 4a). Fora deles, a resposta é tratada como inválida: a loja nunca manda o
   * comprador para um endereço que não seja do Asaas. Padrão: produção e sandbox.
   */
  ASAAS_HOSTS_FATURA: listaSeparadaPorVirgula
    .pipe(z.array(z.string().regex(/^[a-z0-9.-]{1,253}$/)).min(1))
    .default(['www.asaas.com', 'sandbox.asaas.com']),
  /** Tempo máximo de cada chamada ao Asaas; estourou, a fila repete (provedor_indisponivel). */
  ASAAS_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
  /**
   * Endereço público da API, sem barra no fim (ex.: https://api.exemplo.com.br). O worker monta com
   * ele a URL do webhook que cria na conta do Asaas do lojista (fatia 3c). Em produção, obrigatória
   * e https (salvo no compose local, onde os adaptadores falsos valem). Fora de produção, sem ela o
   * teste de conexão só confere a chave e não cria o webhook.
   */
  API_URL_PUBLICA: z
    .url({ protocol: /^https?$/ })
    .refine((valor) => !valor.endsWith('/'), 'sem barra no fim')
    .optional(),
  /**
   * IPs de onde o Asaas envia os webhooks (fatia 3c; docs.asaas.com, "IPs oficiais"). As falhas
   * vindas deles não contam no balde global de falhas por IP (qualquer conta do Asaas cadastra a
   * URL de qualquer loja), só no da loja. Padrão: os de produção da documentação.
   */
  IPS_WEBHOOK_ASAAS: listaSeparadaPorVirgula
    .pipe(z.array(z.union([z.ipv4(), z.ipv6()])))
    .default(['52.67.12.206', '18.230.8.159', '54.94.136.112', '54.94.183.101']),
  /**
   * "sim" libera os adaptadores falsos com NODE_ENV=production (a verificação humana, e o pagamento
   * e o frete falsos, que cada loja liga em Integrações). Só para o compose local de réplicas; nunca
   * num ambiente com lojas de verdade.
   */
  PERMITIR_ADAPTADORES_FALSOS: z.enum(['sim', 'nao']).default('nao'),
  /**
   * "sim" libera o botão de simular pagamento com NODE_ENV=production (além do pagamento falso).
   * Liberação própria: com ela, qualquer comprador marca o próprio pedido como pago. Só no compose
   * local de réplicas. Fora de produção a simulação vale sempre com o falso.
   */
  PERMITIR_SIMULAR_PAGAMENTO: z.enum(['sim', 'nao']).default('nao'),
  /**
   * Endereço público do painel do lojista: links dos e-mails ao lojista (por isso obrigatório no
   * worker) e retorno da autorização do Melhor Envio, que a renovação no worker também informa.
   */
  PAINEL_URL: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * Endereço público das imagens derivadas (domínio próprio na frente do R2, ou o MinIO no
   * compose), terminado no bucket. Ex.: https://img.exemplo.com.br. As URLs viram
   * <base>/publico/lojas/<loja>/produtos/<produto>/<imagem>-v<versao>-<largura>.webp.
   */
  IMAGENS_URL_PUBLICA: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * Armazenamento S3 (R2 em produção, MinIO no compose). ARMAZENAMENTO_ENDPOINT é o endereço que a
   * API e o worker usam; ARMAZENAMENTO_ENDPOINT_PUBLICO é o que o navegador alcança (o host entra na
   * assinatura da URL de envio). Credencial própria da aplicação, só com acesso ao bucket.
   * Em produção, todas obrigatórias; fora dela, sem elas as rotas de imagem respondem 503.
   */
  ARMAZENAMENTO_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  ARMAZENAMENTO_ENDPOINT_PUBLICO: z.url({ protocol: /^https?$/ }).optional(),
  ARMAZENAMENTO_REGIAO: z.string().min(1).default('auto'),
  ARMAZENAMENTO_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .optional(),
  ARMAZENAMENTO_CHAVE_ACESSO: z.string().min(3).optional(),
  ARMAZENAMENTO_CHAVE_SECRETA: z.string().min(8).optional(),
  /** Limite provisório de imagens por produto, até os planos (seção 8.10) definirem. */
  LIMITE_IMAGENS_PRODUTO: z.coerce.number().int().min(1).max(100).default(20),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  /** Prefixo das chaves das filas BullMQ (ambientes que dividem um Redis usam prefixos próprios). */
  FILAS_PREFIXO: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,30}$/)
    .default('filas'),
  /** Origens do painel do lojista: CORS e escritas de todas as rotas, menos /master/*. */
  CORS_ORIGINS: listaDeOrigens.default([]),
  /** Origens do Master: só as rotas /master/*. Nenhuma origem pode estar nas duas listas. */
  MASTER_ORIGINS: listaDeOrigens.default([]),
  TRUST_PROXY: trustProxy.default(false),
  /** Tempo entre marcar "não pronto" e fechar o servidor, para o balanceador parar de enviar tráfego. */
  SHUTDOWN_DELAY_MS: z.coerce.number().int().min(0).default(0),
  /** Tempo máximo do encerramento gracioso antes de forçar a saída. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
});

export type Configuracao = z.infer<typeof configuracaoSchema>;

export const CONFIGURACAO = Symbol('CONFIGURACAO');

/** Chaves públicas dos exemplos (.env.example, compose e demo:resend): nunca valem em produção. */
const CHAVES_DE_EXEMPLO = [
  'v1:ZGVzZW52b2x2aW1lbnRvLXNvbWVudGUtMzItYnl0ZXM=',
  'ZGVzZW52b2x2aW1lbnRvLWhtYWMtc29tZW50ZS0zMmI=',
  'ZGVzZW52b2x2aW1lbnRvLWNoYXZlLXZpdHJpbmUtMzI=',
  'whsec_c2VncmVkby1kZS10ZXN0ZS1kby13ZWJob29r',
];

/** A rota de simulação do pagamento falso pode responder (fora de produção, ou com a liberação). */
export function simulacaoPagamentoLiberada(
  config: Pick<Configuracao, 'NODE_ENV' | 'PERMITIR_SIMULAR_PAGAMENTO'>,
): boolean {
  return config.NODE_ENV !== 'production' || config.PERMITIR_SIMULAR_PAGAMENTO === 'sim';
}

/**
 * Os adaptadores de teste (pagamento falso, frete fixo, verificação humana falsa) valem: fora de
 * produção, ou com PERMITIR_ADAPTADORES_FALSOS=sim (compose local de réplicas).
 */
export function adaptadoresFalsosPermitidos(
  config: Pick<Configuracao, 'NODE_ENV' | 'PERMITIR_ADAPTADORES_FALSOS'>,
): boolean {
  return config.NODE_ENV !== 'production' || config.PERMITIR_ADAPTADORES_FALSOS === 'sim';
}

/**
 * Exigências que dependem do serviço (API ou worker), conferidas na subida. Só nomes de variáveis
 * na mensagem.
 */
export function validarConfiguracaoDoServico(
  config: Configuracao,
  servico: 'api' | 'worker',
): Configuracao {
  const faltando: string[] = [];
  // As credenciais das integrações são decifradas na API e no worker.
  if (!config.CHAVE_SEGREDOS) faltando.push('CHAVE_SEGREDOS');
  if (servico === 'api' && config.VERIFICADOR_HUMANO === 'turnstile') {
    if (!config.TURNSTILE_CHAVE_SITE) faltando.push('TURNSTILE_CHAVE_SITE');
    if (!config.TURNSTILE_CHAVE_SECRETA) faltando.push('TURNSTILE_CHAVE_SECRETA');
    // O desafio só vale se resolvido no domínio das lojas.
    if (!config.DOMINIO_LOJAS) faltando.push('DOMINIO_LOJAS');
  }
  // Aplicativo do Melhor Envio pela metade: melhor não subir do que sumir do painel sem aviso.
  for (const ambiente of ['SANDBOX', 'PRODUCAO'] as const) {
    const id = `MELHOR_ENVIO_CLIENT_ID_${ambiente}` as const;
    const segredo = `MELHOR_ENVIO_CLIENT_SECRET_${ambiente}` as const;
    if (config[id] && !config[segredo]) faltando.push(segredo);
    if (config[segredo] && !config[id]) faltando.push(id);
  }
  if (config.MELHOR_ENVIO_CLIENT_ID_SANDBOX || config.MELHOR_ENVIO_CLIENT_ID_PRODUCAO) {
    if (!config.MELHOR_ENVIO_CONTATO) faltando.push('MELHOR_ENVIO_CONTATO');
    if (!config.PAINEL_URL) faltando.push('PAINEL_URL');
  }
  if (servico === 'worker' && adaptadoresFalsosPermitidos(config)) {
    // O worker assina e envia o webhook do pagamento falso para a API.
    if (!config.API_URL_INTERNA) faltando.push('API_URL_INTERNA');
    if (!config.CHAVE_HMAC) faltando.push('CHAVE_HMAC');
  }
  const problemas: string[] = [];
  if (servico === 'worker') {
    // Links dos e-mails ao lojista.
    if (!config.PAINEL_URL && !faltando.includes('PAINEL_URL')) faltando.push('PAINEL_URL');
    if (config.EMAIL_PROVEDOR === 'resend') {
      if (!config.RESEND_CHAVE_API) faltando.push('RESEND_CHAVE_API');
      if (!config.EMAIL_REMETENTE) faltando.push('EMAIL_REMETENTE');
      if (!config.EMAIL_NOME_PLATAFORMA) faltando.push('EMAIL_NOME_PLATAFORMA');
      // A chave de API e os dados do pedido vão na chamada.
      if (config.NODE_ENV === 'production' && !config.RESEND_URL.startsWith('https://')) {
        problemas.push('RESEND_URL: use https em produção');
      }
      // O link do convite leva o token.
      if (config.NODE_ENV === 'production' && config.PAINEL_URL?.startsWith('http://')) {
        problemas.push('PAINEL_URL: use https em produção');
      }
    } else if (!adaptadoresFalsosPermitidos(config)) {
      problemas.push('EMAIL_PROVEDOR: adaptador de teste em produção');
    }
  }
  problemas.unshift(...faltando.map((nome) => `${nome}: obrigatória no ${servico}`));
  if (problemas.length > 0) throw new Error(`Configuração inválida. ${problemas.join('; ')}`);
  return config;
}

export function carregarConfiguracao(env: NodeJS.ProcessEnv = process.env): Configuracao {
  const resultado = configuracaoSchema
    .superRefine((config, ctx) => {
      // Um XSS no painel do lojista não pode alcançar a sessão da equipe, nem o contrário.
      if (config.MASTER_ORIGINS.some((origem) => config.CORS_ORIGINS.includes(origem))) {
        ctx.addIssue({
          code: 'custom',
          path: ['MASTER_ORIGINS'],
          message: 'origem repetida em CORS_ORIGINS',
        });
      }
      if (config.NODE_ENV !== 'production') return;
      for (const nome of [
        'ARMAZENAMENTO_ENDPOINT',
        'ARMAZENAMENTO_ENDPOINT_PUBLICO',
        'ARMAZENAMENTO_BUCKET',
        'ARMAZENAMENTO_CHAVE_ACESSO',
        'ARMAZENAMENTO_CHAVE_SECRETA',
        'IMAGENS_URL_PUBLICA',
        'DOMINIO_LOJAS',
        'CHAVE_VITRINE',
      ] as const) {
        if (!config[nome]) {
          ctx.addIssue({ code: 'custom', path: [nome], message: 'obrigatória em produção' });
        }
      }
      if (config.VERIFICADOR_HUMANO === 'falso' && config.PERMITIR_ADAPTADORES_FALSOS !== 'sim') {
        ctx.addIssue({
          code: 'custom',
          path: ['VERIFICADOR_HUMANO'],
          message: 'adaptador de teste em produção',
        });
      }
      // As chaves de teste do Turnstile aprovam qualquer um: valem tanto quanto o falso.
      if (config.VERIFICADOR_HUMANO === 'turnstile') {
        if (config.PERMITIR_ADAPTADORES_FALSOS !== 'sim') {
          for (const [nome, deTeste] of [
            ['TURNSTILE_CHAVE_SITE', chaveSiteDeTeste],
            ['TURNSTILE_CHAVE_SECRETA', chaveSecretaDeTeste],
          ] as const) {
            const valor = config[nome];
            if (valor && deTeste(valor)) {
              ctx.addIssue({ code: 'custom', path: [nome], message: 'chave de teste em produção' });
            }
          }
        }
        if (!config.TURNSTILE_URL.startsWith('https://')) {
          ctx.addIssue({
            code: 'custom',
            path: ['TURNSTILE_URL'],
            message: 'use https em produção',
          });
        }
      }
      // A credencial do lojista e o segredo do aplicativo vão na chamada: nunca em texto aberto.
      for (const nome of [
        'ASAAS_URL_SANDBOX',
        'ASAAS_URL_PRODUCAO',
        'MELHOR_ENVIO_URL_SANDBOX',
        'MELHOR_ENVIO_URL_PRODUCAO',
      ] as const) {
        if (!config[nome].startsWith('https://')) {
          ctx.addIssue({ code: 'custom', path: [nome], message: 'use https em produção' });
        }
      }
      // O código da autorização volta na URL do painel.
      if (
        config.MELHOR_ENVIO_CLIENT_ID_PRODUCAO &&
        config.PAINEL_URL?.startsWith('http://') &&
        config.PERMITIR_ADAPTADORES_FALSOS !== 'sim'
      ) {
        ctx.addIssue({ code: 'custom', path: ['PAINEL_URL'], message: 'use https em produção' });
      }
      // O Asaas só chama a API por um endereço público; o token do webhook vai no cabeçalho.
      if (!config.API_URL_PUBLICA) {
        ctx.addIssue({
          code: 'custom',
          path: ['API_URL_PUBLICA'],
          message: 'obrigatória em produção',
        });
      } else if (
        !config.API_URL_PUBLICA.startsWith('https://') &&
        config.PERMITIR_ADAPTADORES_FALSOS !== 'sim'
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['API_URL_PUBLICA'],
          message: 'use https em produção',
        });
      }
      for (const nome of [
        'CHAVE_SEGREDOS',
        'CHAVE_HMAC',
        'CHAVE_VITRINE',
        'RESEND_SEGREDO_WEBHOOK',
      ] as const) {
        if (config[nome] && CHAVES_DE_EXEMPLO.includes(config[nome])) {
          ctx.addIssue({ code: 'custom', path: [nome], message: 'chave de exemplo em produção' });
        }
      }
      // Cada chave com uma função: a CHAVE_VITRINE também fica na loja, exposta à internet, e não
      // pode servir para os segredos nem para o HMAC da API.
      const semVersao = (valor: string | undefined) => valor?.replace(/^v\d+:/, '');
      const vistas = new Map<string, string>();
      for (const nome of ['CHAVE_SEGREDOS', 'CHAVE_HMAC', 'CHAVE_VITRINE'] as const) {
        const valor = semVersao(config[nome]);
        if (!valor) continue;
        const anterior = vistas.get(valor);
        if (anterior) {
          ctx.addIssue({ code: 'custom', path: [nome], message: `igual a ${anterior}` });
        }
        vistas.set(valor, nome);
      }
      // A vitrine fala com a API só pelo servidor (BFF): uma origem de loja no CORS ganharia
      // credenciais e passaria no GuardOrigem das rotas do painel.
      const dominioLojas = config.DOMINIO_LOJAS;
      if (dominioLojas) {
        for (const nome of ['CORS_ORIGINS', 'MASTER_ORIGINS'] as const) {
          for (const origem of config[nome]) {
            const host = URL.parse(origem)?.hostname ?? '';
            if (host === dominioLojas || host.endsWith(`.${dominioLojas}`)) {
              ctx.addIssue({
                code: 'custom',
                path: [nome],
                message: 'origem de loja não pode ter CORS',
              });
            }
          }
        }
      }
    })
    .safeParse(env);
  if (!resultado.success) {
    // Só nomes de variáveis e o motivo: nunca o valor, que pode ser um segredo.
    const problemas = resultado.error.issues.map(
      (problema) => `${problema.path.join('.')}: ${problema.message}`,
    );
    throw new Error(`Configuração inválida. ${problemas.join('; ')}`);
  }
  return resultado.data;
}
