import type { SaudeVivoLojaResposta } from '@ecommerce/contratos';

/** O processo está de pé. Não checa dependências nem lê a configuração. */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const corpo: SaudeVivoLojaResposta = {
    status: 'ok',
    servico: 'loja',
    versao: process.env.APP_VERSION?.trim() || 'local',
  };
  return Response.json(corpo, { headers: { 'Cache-Control': 'no-store' } });
}
