import type { SaudeProntoLojaResposta } from '@ecommerce/contratos';
import { clienteRedis } from '../../../lib/cache-vitrine';
import { configuracao } from '../../../lib/configuracao';
import { registrar } from '../../../lib/log';

/**
 * Pode receber tráfego: configuração válida. O Redis aparece no estado, mas não derruba a
 * prontidão (é só cache). Nunca mostra endereços, mensagens de erro ou segredos.
 */
export const dynamic = 'force-dynamic';

const SEM_CACHE = { 'Cache-Control': 'no-store' };

async function estadoRedis(): Promise<SaudeProntoLojaResposta['dependencias']['redis']> {
  const redis = clienteRedis();
  if (!redis) return { status: 'desligado' };
  const inicio = performance.now();
  try {
    await redis.ping();
    return { status: 'ok', latenciaMs: Math.round(performance.now() - inicio) };
  } catch {
    return { status: 'falha', latenciaMs: Math.round(performance.now() - inicio) };
  }
}

export async function GET(): Promise<Response> {
  let versao = 'local';
  try {
    versao = configuracao().APP_VERSION;
  } catch (erro) {
    // A mensagem já vem sem valores (só nomes e problemas).
    registrar('error', 'configuração inválida', {
      erro: erro instanceof Error ? erro.message : 'desconhecido',
    });
    const corpo: SaudeProntoLojaResposta = {
      status: 'falha',
      servico: 'loja',
      versao,
      dependencias: { redis: { status: 'desligado' } },
    };
    return Response.json(corpo, { status: 503, headers: SEM_CACHE });
  }

  const corpo: SaudeProntoLojaResposta = {
    status: 'ok',
    servico: 'loja',
    versao,
    dependencias: { redis: await estadoRedis() },
  };
  return Response.json(corpo, { headers: SEM_CACHE });
}
