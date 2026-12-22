import { createInterface } from 'node:readline';
import {
  CHAVE_RESEND_FALSA,
  montarAviso,
  ResendFalso,
  SEGREDO_WEBHOOK_FALSO,
  type TipoAvisoResend,
} from './resend-falso.js';

/*
 * Demonstração local dos e-mails (etapa 6, fatia 1): sobe o servidor falso do Resend fora dos testes
 * e mostra numa página os e-mails recebidos. Só desenvolvimento: fica em `test/`, fora do build.
 *
 *   pnpm --filter @ecommerce/api demo:resend
 *
 * Porta: DEMO_RESEND_PORTA (padrão 3997). Comandos no terminal: `falhar STATUS` (ex.: 503),
 * `normal`, `limpar`, `sair`. `devolver N`, `reclamar N` e `bloquear N` mandam à API o aviso do
 * e-mail N da página (fatia 2c). API: DEMO_RESEND_API (padrão http://127.0.0.1:3000).
 */

/** O script fala com quem está no terminal (o lint barra `console`). */
const escrever = (texto: string) => process.stdout.write(`${texto}\n`);
const COMANDOS =
  'Comandos: falhar STATUS | normal | limpar | devolver N | reclamar N | bloquear N | sair';
const API = process.env.DEMO_RESEND_API ?? 'http://127.0.0.1:3000';
const AVISOS = new Map<string, TipoAvisoResend>([
  ['devolver', 'email.bounced'],
  ['reclamar', 'email.complained'],
  ['bloquear', 'email.suppressed'],
]);

const escapar = (valor: string) => valor.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** `/`: lista dos e-mails. `/emails/N`: o HTML do e-mail N, como quem recebe o vê. */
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
escrever('Ponha no apps/api/.env (e reinicie a API e o worker):');
escrever('  EMAIL_PROVEDOR=resend');
escrever('  EMAIL_REMETENTE=pedidos@plataforma.test');
escrever('  EMAIL_NOME_PLATAFORMA=Plataforma de teste');
escrever(`  RESEND_CHAVE_API=${CHAVE_RESEND_FALSA}`);
escrever(`  RESEND_URL=${falso.url}`);
escrever(`  RESEND_SEGREDO_WEBHOOK=${SEGREDO_WEBHOOK_FALSO}`);
escrever(COMANDOS);

/** `numero`: o da lista na página, a partir de 1. */
async function avisar(tipo: TipoAvisoResend, numero: number): Promise<void> {
  const email = falso.emails[numero - 1];
  if (!email) {
    escrever(`Não há e-mail ${numero}. Recebidos: ${falso.emails.length}`);
    return;
  }
  const { corpo, cabecalhos } = montarAviso(email, tipo);
  try {
    const { status } = await fetch(`${API}/webhooks/email/resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...cabecalhos },
      body: corpo,
    });
    escrever(`${tipo} do e-mail ${numero}: a API respondeu ${status}`);
  } catch {
    escrever(`A API não respondeu em ${API}`);
  }
}

async function encerrar(): Promise<void> {
  await falso.fechar();
  process.exit(0);
}

createInterface({ input: process.stdin }).on('line', (linha) => {
  const [comando, valor] = linha.trim().split(/\s+/);
  const aviso = AVISOS.get(comando ?? '');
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
  } else if (aviso) {
    void avisar(aviso, Number(valor));
  } else if (comando === 'sair') {
    void encerrar();
  } else if (comando) {
    escrever(COMANDOS);
  }
});
process.on('SIGINT', () => void encerrar());
process.on('SIGTERM', () => void encerrar());
