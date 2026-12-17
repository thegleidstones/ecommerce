/**
 * Desafio anti-robô do checkout (Turnstile, quando entrar; decisão 0006). O adaptador real confere
 * o token na API do provedor; o token vale uma vez e nunca vai para o log.
 */
export interface VerificadorHumano {
  /** true se o token prova um visitante humano. `ip` é o do cliente, quando conhecido. */
  verificar(token: string | null, ip: string | null): Promise<boolean>;
}

export const VERIFICADOR_HUMANO = Symbol('VERIFICADOR_HUMANO');
