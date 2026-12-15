import { z } from 'zod';

const listaSeparadaPorVirgula = z.string().transform((valor) =>
  valor
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);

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
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  CORS_ORIGINS: listaSeparadaPorVirgula.default([]),
  /** Tempo entre marcar "não pronto" e fechar o servidor, para o balanceador parar de enviar tráfego. */
  SHUTDOWN_DELAY_MS: z.coerce.number().int().min(0).default(0),
  /** Tempo máximo do encerramento gracioso antes de forçar a saída. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
});

export type Configuracao = z.infer<typeof configuracaoSchema>;

export const CONFIGURACAO = Symbol('CONFIGURACAO');

export function carregarConfiguracao(env: NodeJS.ProcessEnv = process.env): Configuracao {
  const resultado = configuracaoSchema.safeParse(env);
  if (!resultado.success) {
    // Só nomes de variáveis e o motivo: nunca o valor, que pode ser um segredo.
    const problemas = resultado.error.issues.map(
      (problema) => `${problema.path.join('.')}: ${problema.message}`,
    );
    throw new Error(`Configuração inválida. ${problemas.join('; ')}`);
  }
  return resultado.data;
}
