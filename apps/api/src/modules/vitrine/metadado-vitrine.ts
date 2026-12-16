/**
 * Marca as rotas da vitrine (a suíte de isolamento confere que todas passam pelo GuardVitrine; o
 * GuardOrigem libera as escritas delas, que exigem a assinatura da loja). Arquivo próprio para o
 * GuardOrigem (infra) não importar o guard da vitrine.
 */
export const METADADO_VITRINE = 'acesso:vitrine';
