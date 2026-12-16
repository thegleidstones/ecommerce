/**
 * Log em JSON na saída padrão (uma linha por evento), como a API. Nunca leve segredos, endereços
 * com credenciais ou dados do visitante nos campos.
 */
export function registrar(
  nivel: 'info' | 'warn' | 'error',
  mensagem: string,
  campos: Record<string, string | number | boolean> = {},
): void {
  const linha = JSON.stringify({
    level: nivel,
    time: new Date().toISOString(),
    servico: 'loja',
    msg: mensagem,
    ...campos,
  });
  if (nivel === 'info') process.stdout.write(`${linha}\n`);
  else process.stderr.write(`${linha}\n`);
}
