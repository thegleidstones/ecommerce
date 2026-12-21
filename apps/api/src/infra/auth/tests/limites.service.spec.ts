import { randomBytes, randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Configuracao } from '../../../config/configuracao.js';
import { LimitesService, MuitasTentativasException } from '../limites.service.js';

/** Redis em memória com só o que os tetos usam (INCR + PEXPIRE na mesma transação, GET, o DECR condicional). */
function redisEmMemoria() {
  const valores = new Map<string, number>();
  const redis = {
    multi() {
      const ops: (() => [null, number])[] = [];
      const fila = {
        incr(chave: string) {
          ops.push(() => {
            const novo = (valores.get(chave) ?? 0) + 1;
            valores.set(chave, novo);
            return [null, novo];
          });
          return fila;
        },
        pexpire() {
          ops.push(() => [null, 1]);
          return fila;
        },
        exec: () => Promise.resolve(ops.map((op) => op())),
      };
      return fila;
    },
    get: (chave: string) => Promise.resolve(valores.has(chave) ? String(valores.get(chave)) : null),
    // Só o script DESCONTAR_SE_EXISTE: DECR se a chave existe.
    eval: (_script: string, _n: number, chave: string) => {
      if (!valores.has(chave)) return Promise.resolve(0);
      valores.set(chave, valores.get(chave)! - 1);
      return Promise.resolve(valores.get(chave));
    },
  };
  return { redis: redis as unknown as Redis, valores };
}

const configuracao = { CHAVE_HMAC: randomBytes(32).toString('base64') } as Configuracao;

let limites: LimitesService;
let valores: Map<string, number>;

beforeEach(() => {
  const memoria = redisEmMemoria();
  valores = memoria.valores;
  limites = new LimitesService(memoria.redis, configuracao);
});

async function vezes(n: number, acao: () => Promise<void>) {
  for (let i = 0; i < n; i++) await acao();
}

describe('tetos do webhook de pagamento', () => {
  /** Webhook recusado: contou em antesDoWebhook e não foi descontado. */
  const falhar = (ip: string | null) => limites.antesDoWebhook(randomUUID(), ip);
  /** Webhook aceito: conta e desconta. */
  const aceitar = async (loja: string, ip: string | null) => {
    await limites.antesDoWebhook(loja, ip);
    await limites.webhookAceito(loja, ip);
  };

  it('só as falhas ficam contadas: webhooks aceitos nunca barram o provedor', async () => {
    const ip = '203.0.113.7';
    // Muitos webhooks aceitos, de várias lojas, do mesmo IP do provedor.
    for (let i = 0; i < 100; i++) await aceitar(randomUUID(), ip);

    await vezes(30, () => falhar(ip));
    await expect(limites.antesDoWebhook(randomUUID(), ip)).rejects.toBeInstanceOf(
      MuitasTentativasException,
    );
    // Outro IP segue livre.
    await expect(limites.antesDoWebhook(randomUUID(), '198.51.100.1')).resolves.toBeUndefined();
  });

  it('29 falhas ainda passam; a 31ª tentativa é barrada', async () => {
    const ip = '203.0.113.8';
    await vezes(29, () => falhar(ip));
    await expect(falhar(ip)).resolves.toBeUndefined();
    await expect(falhar(ip)).rejects.toBeInstanceOf(MuitasTentativasException);
  });

  it('rajada em paralelo: passam no máximo 30 antes de qualquer resposta', async () => {
    const ip = '203.0.113.11';
    const resultados = await Promise.allSettled(Array.from({ length: 100 }, () => falhar(ip)));
    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(30);
  });

  it('IP desconhecido não entra no balde global (não nega a todos); vale o teto da loja', async () => {
    await vezes(100, () => falhar(null));
    await expect(falhar(null)).resolves.toBeUndefined();
    const loja = randomUUID();
    await vezes(600, () => aceitar(loja, null));
    await expect(limites.antesDoWebhook(loja, null)).rejects.toBeInstanceOf(
      MuitasTentativasException,
    );
  });

  it('desconto sem balde (venceu a janela) não cria chave', async () => {
    await limites.webhookAceito(randomUUID(), '203.0.113.12');
    await limites.webhookAceito(randomUUID(), '203.0.113.12', { provedorDoIp: 'asaas' });
    expect(valores.size).toBe(0);
  });

  it('teto total por loja e IP: inundar uma loja não afeta outra loja nem outro IP', async () => {
    const ip = '203.0.113.9';
    const [inundada, outra] = [randomUUID(), randomUUID()];
    await vezes(600, () => aceitar(inundada, ip));
    await expect(limites.antesDoWebhook(inundada, ip)).rejects.toBeInstanceOf(
      MuitasTentativasException,
    );
    await expect(limites.antesDoWebhook(outra, ip)).resolves.toBeUndefined();
    await expect(limites.antesDoWebhook(inundada, '198.51.100.2')).resolves.toBeUndefined();
  });

  it('as chaves levam a loja e nunca o IP em claro', async () => {
    const ip = '203.0.113.10';
    const loja = randomUUID();
    await limites.antesDoWebhook(loja, ip);
    const chaves = [...valores.keys()];
    expect(chaves.some((c) => c.startsWith(`tenant:${loja}:limite:webhook:`))).toBe(true);
    expect(chaves.some((c) => c.startsWith('limite:webhook-falhas:'))).toBe(true);
    expect(chaves.join(' ')).not.toContain(ip);
  });
});

describe('tetos do webhook vindo dos IPs do provedor (A1 da 0008)', () => {
  const DO_PROVEDOR = { provedorDoIp: 'asaas' };
  const ip = '52.67.12.206';

  it('falhas do IP do provedor não contam no balde global: as outras lojas seguem livres', async () => {
    // Uma conta do Asaas com o token errado mira várias lojas: muito além do teto global (30).
    for (let i = 0; i < 200; i++) await limites.antesDoWebhook(randomUUID(), ip, DO_PROVEDOR);
    await expect(limites.antesDoWebhook(randomUUID(), ip, DO_PROVEDOR)).resolves.toBeUndefined();
    expect([...valores.keys()].some((c) => c.startsWith('limite:webhook-falhas:'))).toBe(false);
  });

  it('nem no teto total da loja: entregas aceitas além de 600 passam', async () => {
    const loja = randomUUID();
    for (let i = 0; i < 700; i++) {
      await limites.antesDoWebhook(loja, ip, DO_PROVEDOR);
      await limites.webhookAceito(loja, ip, DO_PROVEDOR);
    }
    await expect(limites.antesDoWebhook(loja, ip, DO_PROVEDOR)).resolves.toBeUndefined();
  });

  it('as falhas contam só na loja visada: a 101ª é barrada, outra loja não é afetada', async () => {
    const [visada, outra] = [randomUUID(), randomUUID()];
    await vezes(100, () => limites.antesDoWebhook(visada, ip, DO_PROVEDOR));
    await expect(limites.antesDoWebhook(visada, ip, DO_PROVEDOR)).rejects.toBeInstanceOf(
      MuitasTentativasException,
    );
    await expect(limites.antesDoWebhook(outra, ip, DO_PROVEDOR)).resolves.toBeUndefined();
    expect(
      [...valores.keys()].some(
        (c) => c === `tenant:${visada}:limite:webhook-falhas-provedor:asaas`,
      ),
    ).toBe(true);
    // Outro provedor com IPs próprios não é afetado pelas falhas do Asaas na mesma loja.
    await expect(
      limites.antesDoWebhook(visada, ip, { provedorDoIp: 'outro' }),
    ).resolves.toBeUndefined();
  });

  it('teto alto do provedor em todas as lojas (varredura com IP forjado): a 5001ª é barrada', async () => {
    for (let i = 0; i < 5000; i++) await limites.antesDoWebhook(randomUUID(), ip, DO_PROVEDOR);
    await expect(limites.antesDoWebhook(randomUUID(), ip, DO_PROVEDOR)).rejects.toBeInstanceOf(
      MuitasTentativasException,
    );
    // Entregas aceitas descontam: o provedor legítimo não chega ao teto.
    const loja = randomUUID();
    await limites.webhookAceito(loja, ip, DO_PROVEDOR);
    await limites.webhookAceito(loja, ip, DO_PROVEDOR);
    await expect(limites.antesDoWebhook(loja, ip, DO_PROVEDOR)).resolves.toBeUndefined();
  });

  it('o mesmo IP fora da lista segue no balde global', async () => {
    await vezes(30, () => limites.antesDoWebhook(randomUUID(), ip));
    await expect(limites.antesDoWebhook(randomUUID(), ip)).rejects.toBeInstanceOf(
      MuitasTentativasException,
    );
    await expect(limites.antesDoWebhook(randomUUID(), ip, DO_PROVEDOR)).resolves.toBeUndefined();
  });
});

describe('teto do teste de conexão', () => {
  it('10 por loja e provedor; a 11ª é recusada; outra loja segue livre', async () => {
    const [loja, outra] = [randomUUID(), randomUUID()];
    await vezes(10, () => limites.testeDeIntegracao(loja, 'pagamento', 'falso'));
    await expect(limites.testeDeIntegracao(loja, 'pagamento', 'falso')).rejects.toBeInstanceOf(
      MuitasTentativasException,
    );
    await expect(limites.testeDeIntegracao(outra, 'pagamento', 'falso')).resolves.toBeUndefined();
    // O falso existe nas duas categorias: cada uma tem o próprio teto.
    await expect(limites.testeDeIntegracao(loja, 'frete', 'falso')).resolves.toBeUndefined();
  });
});
