import type { CategoriaIntegracao } from '@ecommerce/contratos';
import type { CofreSegredos } from '../../infra/auth/cofre-segredos.js';

/**
 * Contexto (AAD) da cifra das credenciais: amarra o texto cifrado à loja, à categoria e ao
 * provedor. A credencial de uma loja não decifra na linha de outra, nem como outro provedor.
 */
export function contextoCredenciais(
  tenantId: string,
  categoria: CategoriaIntegracao,
  provedor: string,
): string {
  return `integracao:${tenantId}:${categoria}:${provedor}`;
}

/** Cifra o objeto de credenciais (JSON) para guardar em integracoes_loja.credenciais_cifradas. */
export function cifrarCredenciais(
  cofre: CofreSegredos,
  dono: { tenantId: string; categoria: CategoriaIntegracao; provedor: string },
  credenciais: Readonly<Record<string, unknown>>,
): string {
  return cofre.cifrar(
    JSON.stringify(credenciais),
    contextoCredenciais(dono.tenantId, dono.categoria, dono.provedor),
  );
}

/** A cifra não abre: outra loja, outro provedor, alterada ou chave trocada. Sem detalhe do motivo. */
export class CredenciaisIlegiveisError extends Error {
  constructor() {
    super('Credenciais da integração ilegíveis.');
    this.name = 'CredenciaisIlegiveisError';
  }
}

/** Decifra; CredenciaisIlegiveisError se a cifra não é desta loja, categoria e provedor. */
export function decifrarCredenciais(
  cofre: CofreSegredos,
  dono: { tenantId: string; categoria: CategoriaIntegracao; provedor: string },
  cifrado: string,
): Record<string, unknown> {
  let valor: unknown;
  try {
    valor = JSON.parse(
      cofre.decifrar(cifrado, contextoCredenciais(dono.tenantId, dono.categoria, dono.provedor)),
    );
  } catch {
    // Nunca o erro original: pode trazer pedaço do texto.
    throw new CredenciaisIlegiveisError();
  }
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) {
    throw new CredenciaisIlegiveisError();
  }
  return valor as Record<string, unknown>;
}

/** Dica para o lojista reconhecer a chave guardada: só os 4 últimos caracteres. */
export function dicaDaCredencial(segredo: string): string | null {
  return segredo.length >= 12 ? `…${segredo.slice(-4)}` : null;
}
