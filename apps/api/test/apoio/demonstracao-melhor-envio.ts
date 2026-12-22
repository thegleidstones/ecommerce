import { createInterface } from 'node:readline';
import { APLICATIVO_FALSO, MelhorEnvioFalso } from './melhor-envio-falso.js';

/*
 * Demonstração local da etiqueta (etapa 5, fatia 8d-b): sobe o servidor falso do Melhor Envio
 * fora dos testes, para o lojista conectar a conta pelo painel, cotar no checkout e comprar,
 * imprimir e cancelar etiquetas. Só desenvolvimento: fica em `test/`, fora do build.
 *
 *   pnpm --filter @ecommerce/api demo:melhor-envio
 *
 * Porta: DEMO_MELHOR_ENVIO_PORTA (padrão 3998). Comandos no terminal: `saldo N` (a carteira paga
 * mais N compras), `saldo livre`, `recusar-cancelamento sim|nao`, `sair`.
 */

/** O script fala com quem está no terminal (o lint barra `console`). */
const escrever = (texto: string) => process.stdout.write(`${texto}\n`);

const porta = Number(process.env.DEMO_MELHOR_ENVIO_PORTA ?? 3998);
const falso = await MelhorEnvioFalso.iniciar(porta);

escrever(`Melhor Envio falso em ${falso.url}`);
escrever('Ponha no apps/api/.env (e reinicie a API e o worker):');
escrever(`  MELHOR_ENVIO_URL_SANDBOX=${falso.url}`);
escrever(`  MELHOR_ENVIO_CLIENT_ID_SANDBOX=${APLICATIVO_FALSO.clientId}`);
escrever(`  MELHOR_ENVIO_CLIENT_SECRET_SANDBOX=${APLICATIVO_FALSO.clientSecret}`);
escrever('  MELHOR_ENVIO_CONTATO=demonstracao@exemplo.test');
escrever('No painel, conecte o Melhor Envio no ambiente sandbox: a autorização volta sozinha.');
escrever('Comandos: saldo N | saldo livre | recusar-cancelamento sim|nao | sair');

async function encerrar(): Promise<void> {
  await falso.fechar();
  process.exit(0);
}

const linhas = createInterface({ input: process.stdin });
linhas.on('line', (linha) => {
  const [comando, valor] = linha.trim().split(/\s+/);
  if (comando === 'saldo') {
    falso.saldoPara = valor === 'livre' ? null : Math.max(0, Number(valor) || 0);
    escrever(`Saldo: ${falso.saldoPara === null ? 'livre' : `${falso.saldoPara} compra(s)`}`);
  } else if (comando === 'recusar-cancelamento') {
    falso.recusarCancelamento = valor === 'sim';
    escrever(`Recusar cancelamento: ${falso.recusarCancelamento ? 'sim' : 'não'}`);
  } else if (comando === 'sair') {
    void encerrar();
  } else if (comando) {
    escrever('Comandos: saldo N | saldo livre | recusar-cancelamento sim|nao | sair');
  }
});
// As chamadas gravadas só servem aos testes: aqui, não acumulam.
setInterval(() => {
  falso.chamadas.length = 0;
}, 60_000).unref();
process.on('SIGINT', () => void encerrar());
process.on('SIGTERM', () => void encerrar());
