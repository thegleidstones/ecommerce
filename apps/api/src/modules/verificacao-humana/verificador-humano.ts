import type { VerificacaoVitrine } from '@ecommerce/contratos';

/**
 * Desafio anti-robô do checkout (Turnstile; decisão 0006). O adaptador confere o token na API do
 * provedor; o token vale uma vez e nunca vai para o log. O IP do comprador não vai ao provedor.
 */
export interface VerificadorHumano {
  /** O que a loja precisa para mostrar o desafio; null se não há desafio. */
  readonly desafio: VerificacaoVitrine | null;
  /**
   * true se o token prova um visitante humano; false se falta, venceu, foi repetido ou é inválido.
   * Provedor fora do ar ou mal configurado: ServiceUnavailableException (o checkout recusa).
   */
  verificar(token: string | null): Promise<boolean>;
}

export const VERIFICADOR_HUMANO = Symbol('VERIFICADOR_HUMANO');
