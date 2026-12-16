/**
 * Pool do papel "plataforma" (módulo Master). Só existe na API (null no worker).
 * Importar este token fora de src/infra/plataforma e da saúde é proibido pelo lint.
 */
export const POOL_PLATAFORMA = Symbol('POOL_PLATAFORMA');
