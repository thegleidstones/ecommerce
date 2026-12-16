/**
 * Pool do papel "sistema" (publicador do outbox). Só existe no worker (null na API) e só o
 * PublicadorOutbox o usa: importar este token fora de src/infra/banco e da saúde é proibido pelo lint.
 */
export const POOL_SISTEMA = Symbol('POOL_SISTEMA');
