import 'server-only';
import { z } from 'zod';
import { FORMATO_CHAVE_VITRINE } from '@ecommerce/contratos';

/*
 * Configuração da loja, só por variáveis de ambiente (nunca localhost fixo). Lida na primeira
 * requisição, não no build: o build não precisa das chaves.
 */
/** Chave pública do .env.example (a mesma lista da API): nunca vale em produção. */
const CHAVE_VITRINE_EXEMPLO = 'ZGVzZW52b2x2aW1lbnRvLWNoYXZlLXZpdHJpbmUtMzI=';

const esquema = z.object({
  /** Endereço da API visto pelo servidor da loja (rede interna). */
  API_URL_INTERNA: z.url({ protocol: /^https?$/ }),
  /** Chave HMAC das chamadas /vitrine (32 bytes em base64, mesmo formato da API). Igual à da API. */
  CHAVE_VITRINE: z
    .string()
    .trim()
    .refine((valor) => FORMATO_CHAVE_VITRINE.test(valor), 'CHAVE_VITRINE: use 32 bytes em base64.')
    .refine(
      (valor) => process.env.NODE_ENV !== 'production' || valor !== CHAVE_VITRINE_EXEMPLO,
      'CHAVE_VITRINE de exemplo em produção.',
    )
    .transform((valor) => Buffer.from(valor, 'base64'))
    .refine((chave) => chave.length >= 32, 'CHAVE_VITRINE precisa de pelo menos 32 bytes.'),
  /** Lojas em <subdominio>.<DOMINIO_LOJAS>. */
  DOMINIO_LOJAS: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'DOMINIO_LOJAS inválido.'),
  /** Origem das imagens públicas (R2/CDN), liberada no img-src da CSP. Obrigatória em produção. */
  IMAGENS_URL_PUBLICA: z
    .url({ protocol: /^https?$/ })
    .optional()
    .refine(
      (valor) => process.env.NODE_ENV !== 'production' || valor !== undefined,
      'IMAGENS_URL_PUBLICA é obrigatória em produção.',
    ),
  /**
   * Redis do cache da vitrine, compartilhado pelas réplicas. Obrigatório em produção: sem ele,
   * cada página iria à API. Em dev, sem a variável, a loja lê direto da API.
   */
  REDIS_URL: z
    .url({ protocol: /^rediss?$/ })
    .optional()
    .refine(
      (valor) => process.env.NODE_ENV !== 'production' || valor !== undefined,
      'REDIS_URL é obrigatória em produção.',
    ),
  /**
   * Proxies confiáveis na frente da loja (Caddy, CDN), contados da direita no X-Forwarded-For.
   * O IP do cliente vai para a API nas escritas (limite por IP). 0 = sem proxy (dev): o IP fica
   * desconhecido. Obrigatório (1 ou mais) em produção.
   */
  SALTOS_PROXY: z.coerce
    .number()
    .int()
    .min(0)
    .max(5)
    .default(0)
    .refine(
      (valor) => process.env.NODE_ENV !== 'production' || valor >= 1,
      'SALTOS_PROXY precisa ser 1 ou mais em produção.',
    ),
  /** Versão publicada (aparece no /saude). */
  APP_VERSION: z.string().trim().min(1).default('local'),
});

export type ConfiguracaoLoja = z.infer<typeof esquema>;

let atual: ConfiguracaoLoja | null = null;

export function configuracao(): ConfiguracaoLoja {
  if (!atual) {
    const resultado = esquema.safeParse(process.env);
    if (!resultado.success) {
      // Só os nomes e as mensagens: nunca os valores (a chave é segredo).
      const problemas = resultado.error.issues.map((p) => `${p.path.join('.')}: ${p.message}`);
      throw new Error(`Configuração da loja inválida: ${problemas.join('; ')}`);
    }
    atual = resultado.data;
  }
  return atual;
}

/** Origem (esquema + host + porta) das imagens, para a CSP. */
export function origemImagens(url: string | undefined): string | null {
  return url ? new URL(url).origin : null;
}
