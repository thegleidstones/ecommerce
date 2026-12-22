import { primeiroAdministrador } from './primeiro-administrador.js';

// Uso: pnpm --filter @ecommerce/api equipe:admin --nome "…" --email … --url-master … [--recuperar]
// Na imagem, com as mesmas opções: docker exec -it <contêiner da API> node
// dist/infra/plataforma/primeiro-administrador/executar.js …  Nunca docker run: a saída dele, com o
// link, vai também para o log do contêiner.
try {
  await primeiroAdministrador({
    argumentos: process.argv.slice(2),
    urlPlataforma: process.env.PLATAFORMA_DATABASE_URL,
    terminal: process.stdout.isTTY === true,
    escrever: (texto) => process.stdout.write(`${texto}\n`),
  });
} catch (erro) {
  // Só a mensagem nossa: erros do driver podem trazer host, usuário ou o e-mail gravado.
  const mensagem =
    erro instanceof Error && erro.name === 'ComandoRecusadoError'
      ? erro.message
      : 'Falha ao gravar no banco. Confira PLATAFORMA_DATABASE_URL e se as migrações rodaram.';
  process.stderr.write(`${mensagem}\n`);
  process.exitCode = 1;
}
