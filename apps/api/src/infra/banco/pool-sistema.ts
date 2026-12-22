/**
 * Pool do papel "sistema". Só existe no worker (null na API) e só o PublicadorOutbox e o
 * DestinatariosLojista (endereço dos e-mails ao lojista) o usam: importar este token fora de src/infra/banco e da saúde é proibido pelo lint.
 */
export const POOL_SISTEMA = Symbol('POOL_SISTEMA');
