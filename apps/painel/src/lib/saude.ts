import { type SaudeProntoResposta, saudeProntoRespostaSchema } from '@ecommerce/contratos';

export type ResultadoSaude =
  { tipo: 'resposta'; dados: SaudeProntoResposta } | { tipo: 'erro'; motivo: string };

/**
 * Consulta GET /saude/pronto e valida a resposta com o contrato compartilhado.
 * A API responde 503 com o mesmo corpo quando não está pronta.
 */
export async function buscarSaude(
  apiUrl: string | undefined,
  buscar: typeof fetch = fetch,
): Promise<ResultadoSaude> {
  if (!apiUrl) {
    return { tipo: 'erro', motivo: 'NEXT_PUBLIC_API_URL não definida' };
  }
  try {
    const resposta = await buscar(new URL('/saude/pronto', apiUrl), { cache: 'no-store' });
    const corpo: unknown = await resposta.json();
    const validado = saudeProntoRespostaSchema.safeParse(corpo);
    if (!validado.success) {
      return { tipo: 'erro', motivo: 'resposta fora do contrato' };
    }
    return { tipo: 'resposta', dados: validado.data };
  } catch {
    return { tipo: 'erro', motivo: 'API inacessível' };
  }
}
