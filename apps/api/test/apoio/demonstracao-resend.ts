import { createInterface } from 'node:readline';
import { CHAVE_RESEND_FALSA, ResendFalso } from './resend-falso.js';

/*
 * Demonstração local dos e-mails (etapa 6, fatia 1): sobe o servidor falso do Resend fora dos testes
 * e mostra numa página os e-mails recebidos. Só desenvolvimento: fica em `test/`, fora do build.
 *
 *   pnpm --filter @ecommerce/api demo:resend
 *
 * Porta: DEMO_RESEND_PORTA (padrão 3997). Comandos no terminal: `falhar STATUS` (ex.: 503),
 * `normal`, `limpar`, `sair`.
 */

/** O script fala com quem está no terminal (o lint barra `console`). */
const escrever = (texto: string) => process.stdout.write(`${texto}\n`);
const COMANDOS = 'Comandos: falhar STATUS | normal | limpar | sair';

const escapar = (valor: string) => valor.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** `/`: lista dos e-mails. `/emails/N`: o HTML do e-mail N, como o comprador o vê. */
function pagina(caminho: string, falso: ResendFalso): string | null {
  const indice = /^\/emails\/(\d+)$/.exec(caminho)?.[1];
  if (indice !== undefined) return falso.emails[Number(indice)]?.html ?? null;
  if (caminho !== '/') return null;
  const itens = falso.emails
    .map(
      (e, i) =>
        `<li><a href="/emails/${i}">${escapar(e.subject)}</a><br>De ${escapar(e.from)} para ${escapar(e.to.join(', '))}<br>Respostas para ${escapar(e.reply_to?.join(', ') ?? '(ninguém)')}<pre>${escapar(e.text)}</pre></li>`,
    )
    .reverse()
    .join('');
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>E-mails recebidos</title><style>body{font-family:sans-serif;margin:16px}li{margin-bottom:24px}pre{white-space:pre-wrap;word-break:break-all}</style><h1>E-mails recebidos: ${falso.emails.length}</h1><ol reversed>${itens}</ol></html>`;
}

const falso = await ResendFalso.iniciar(Number(process.env.DEMO_RESEND_PORTA ?? 3997), pagina);

escrever(`Resend falso em ${falso.url} (abra no navegador para ver os e-mails)`);
escrever('Ponha no apps/api/.env (e reinicie o worker):');
escrever('  EMAIL_PROVEDOR=resend');
escrever('  EMAIL_REMETENTE=pedidos@plataforma.test');
escrever(`  RESEND_CHAVE_API=${CHAVE_RESEND_FALSA}`);
escrever(`  RESEND_URL=${falso.url}`);
escrever(COMANDOS);

async function encerrar(): Promise<void> {
  await falso.fechar();
  process.exit(0);
}

createInterface({ input: process.stdin }).on('line', (linha) => {
  const [comando, valor] = linha.trim().split(/\s+/);
  if (comando === 'falhar') {
    const status = Math.trunc(Number(valor)) || 503;
    falso.falharCom(status);
    escrever(`Respondendo ${status}`);
  } else if (comando === 'normal') {
    falso.normalizar();
    escrever('Respondendo normalmente');
  } else if (comando === 'limpar') {
    falso.limpar();
    escrever('E-mails apagados');
  } else if (comando === 'sair') {
    void encerrar();
  } else if (comando) {
    escrever(COMANDOS);
  }
});
process.on('SIGINT', () => void encerrar());
process.on('SIGTERM', () => void encerrar());
