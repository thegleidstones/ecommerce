/**
 * Pool do papel "login_lojista": só executa as funções de credencial do lojista. Só existe na API
 * (null no worker) e só a CredenciaisLojista o usa.
 */
export const POOL_LOGIN = Symbol('POOL_LOGIN');
