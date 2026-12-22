import { createInterface } from 'node:readline';
import { APLICATIVO_FALSO, type EtiquetaFalsa, MelhorEnvioFalso } from './melhor-envio-falso.js';

/*
 * Demonstração local da etiqueta (etapa 5, fatia 8d-b): sobe o servidor falso do Melhor Envio
 * fora dos testes, para o lojista conectar a conta pelo painel, cotar no checkout e comprar,
 * imprimir e cancelar etiquetas. Só desenvolvimento: fica em `test/`, fora do build.
 *
 *   pnpm --filter @ecommerce/api demo:melhor-envio
 *
 * Porta: DEMO_MELHOR_ENVIO_PORTA (padrão 3998). Comandos no terminal: `saldo N` (a carteira paga
 * mais N compras), `saldo livre`, `recusar-cancelamento sim|nao`, `volumes N` (o PAC cota N
 * volumes), `sair`. Rastreio (fatia 8e-b), com o aviso assinado enviado à API em DEMO_API_URL
 * (padrão http://localhost:3000): `etiquetas` lista; `postar`, `entregar`, `nao-entregar` e
 * `cancelar-por-fora` aceitam o id de uma etiqueta ou, sem ele, valem para todas as que podem mudar.
 */

/** O script fala com quem está no terminal (o lint barra `console`). */
const escrever = (texto: string) => process.stdout.write(`${texto}\n`);

const porta = Number(process.env.DEMO_MELHOR_ENVIO_PORTA ?? 3998);
const apiUrl = process.env.DEMO_API_URL ?? 'http://localhost:3000';
const COMANDOS =
  'Comandos: saldo N | saldo livre | recusar-cancelamento sim|nao | volumes N | etiquetas | postar [id] | entregar [id] | nao-entregar [id] | cancelar-por-fora [id] | sair';
const falso = await MelhorEnvioFalso.iniciar(porta);

escrever(`Melhor Envio falso em ${falso.url}`);
escrever('Ponha no apps/api/.env (e reinicie a API e o worker):');
escrever(`  MELHOR_ENVIO_URL_SANDBOX=${falso.url}`);
escrever(`  MELHOR_ENVIO_CLIENT_ID_SANDBOX=${APLICATIVO_FALSO.clientId}`);
escrever(`  MELHOR_ENVIO_CLIENT_SECRET_SANDBOX=${APLICATIVO_FALSO.clientSecret}`);
escrever('  MELHOR_ENVIO_CONTATO=demonstracao@exemplo.test');
escrever('No painel, conecte o Melhor Envio no ambiente sandbox: a autorização volta sozinha.');
escrever(COMANDOS);

interface Mudanca {
  /** Situações de onde a etiqueta pode sair. */
  de: EtiquetaFalsa['status'][];
  para: EtiquetaFalsa['status'];
  evento: string;
}

const MUDANCAS = new Map<string, Mudanca>([
  ['postar', { de: ['generated'], para: 'posted', evento: 'posted' }],
  ['entregar', { de: ['posted', 'undelivered'], para: 'delivered', evento: 'delivered' }],
  ['nao-entregar', { de: ['posted'], para: 'undelivered', evento: 'undelivered' }],
  // O evento se escreve com dois "l"; o status da etiqueta, com um.
  ['cancelar-por-fora', { de: ['paid', 'generated'], para: 'canceled', evento: 'cancelled' }],
]);

/** Muda a situação no provedor falso e avisa a API, como o Melhor Envio faria. */
async function mudar({ de, para, evento }: Mudanca, id: string | undefined): Promise<void> {
  const ids = [...falso.etiquetas]
    .filter(([chave, e]) => (!id || chave === id) && de.includes(e.status))
    .map(([chave]) => chave);
  if (ids.length === 0) escrever('Nenhuma etiqueta pode mudar para essa situação.');
  for (const chave of ids) {
    falso.etiquetas.get(chave)!.status = para;
    const { corpo, assinatura } = falso.webhook(chave, evento, { status: para });
    try {
      const resposta = await fetch(`${apiUrl}/webhooks/frete/melhor_envio`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-me-signature': assinatura },
        body: corpo,
        signal: AbortSignal.timeout(6000),
      });
      escrever(`${chave}: ${para}, a API respondeu ${resposta.status}`);
    } catch {
      escrever(`${chave}: ${para}, mas a API não respondeu em ${apiUrl}`);
    }
  }
}

async function encerrar(): Promise<void> {
  await falso.fechar();
  process.exit(0);
}

const linhas = createInterface({ input: process.stdin });
linhas.on('line', (linha) => {
  const [comando, valor] = linha.trim().split(/\s+/);
  const mudanca = MUDANCAS.get(comando ?? '');
  if (comando === 'saldo') {
    falso.saldoPara = valor === 'livre' ? null : Math.max(0, Number(valor) || 0);
    escrever(`Saldo: ${falso.saldoPara === null ? 'livre' : `${falso.saldoPara} compra(s)`}`);
  } else if (comando === 'recusar-cancelamento') {
    falso.recusarCancelamento = valor === 'sim';
    escrever(`Recusar cancelamento: ${falso.recusarCancelamento ? 'sim' : 'não'}`);
  } else if (comando === 'volumes') {
    falso.volumesPac = Math.max(1, Math.trunc(Number(valor)) || 1);
    escrever(`Volumes do PAC: ${falso.volumesPac}`);
  } else if (comando === 'etiquetas') {
    for (const [id, e] of falso.etiquetas) escrever(`${id} ${e.status} ${e.tracking ?? ''}`);
    if (falso.etiquetas.size === 0) escrever('Nenhuma etiqueta.');
  } else if (mudanca) {
    void mudar(mudanca, valor);
  } else if (comando === 'sair') {
    void encerrar();
  } else if (comando) {
    escrever(COMANDOS);
  }
});
// As chamadas gravadas só servem aos testes: aqui, não acumulam.
setInterval(() => {
  falso.chamadas.length = 0;
}, 60_000).unref();
process.on('SIGINT', () => void encerrar());
process.on('SIGTERM', () => void encerrar());
