/** Vão na URL de /entrar depois de criar ou redefinir a senha, para mostrar o aviso. */
export const CONSULTA_SENHA_CRIADA = '?senha=criada';
export const CONSULTA_SENHA_REDEFINIDA = '?senha=redefinida';

export const AVISOS_DE_SENHA: ReadonlyMap<string, string> = new Map([
  [CONSULTA_SENHA_CRIADA, 'Senha criada. Entre com o seu e-mail e a senha nova.'],
  [CONSULTA_SENHA_REDEFINIDA, 'Senha alterada. Entre com o seu e-mail e a senha nova.'],
]);
