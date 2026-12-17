import { CABECALHOS_VITRINE } from '@ecommerce/contratos';
import { assinarVitrine, resumoCorpo } from '../../src/modules/vitrine/assinatura-vitrine.js';

/** Domínio das lojas nos testes (DOMINIO_LOJAS do setup-ambiente). */
export const DOMINIO_LOJAS_TESTE = 'lojas.teste';
export const IP_CLIENTE_TESTE = '203.0.113.7';

/**
 * IP de conexão novo a cada chamada: os limites por IP ficam no Redis, que sobrevive entre
 * execuções da suíte. Use em requisições que contam no limite (assinatura inválida).
 */
export function ipAleatorio(): string {
  const octeto = () => Math.floor(Math.random() * 254) + 1;
  return `10.${octeto()}.${octeto()}.${octeto()}`;
}

export function hostDaLoja(subdominio: string): string {
  return `${subdominio}.${DOMINIO_LOJAS_TESTE}`;
}

/**
 * Cabeçalhos assinados como a loja (BFF) faria. `chave` padrão = CHAVE_VITRINE do setup-ambiente.
 */
export function comoVitrine(
  host: string,
  metodo: string,
  caminho: string,
  opcoes: {
    chave?: Buffer;
    ip?: string;
    momento?: number;
    /** Corpo exato que vai na requisição (assinado como bytes). */
    corpo?: string;
    carrinho?: string;
    /** Idempotency-Key: vai no cabeçalho e na assinatura (v3). */
    idempotencia?: string;
  } = {},
): Record<string, string> {
  const chave = opcoes.chave ?? Buffer.from(process.env.CHAVE_VITRINE!, 'base64');
  const partes = {
    momento: String(opcoes.momento ?? Date.now()),
    metodo,
    caminho,
    host,
    ip: opcoes.ip ?? IP_CLIENTE_TESTE,
    corpo: resumoCorpo(opcoes.corpo === undefined ? undefined : Buffer.from(opcoes.corpo)),
    carrinho: opcoes.carrinho ?? '',
    idempotencia: opcoes.idempotencia ?? '',
  };
  return {
    ...(opcoes.carrinho ? { [CABECALHOS_VITRINE.carrinho]: opcoes.carrinho } : {}),
    ...(opcoes.idempotencia ? { [CABECALHOS_VITRINE.idempotencia]: opcoes.idempotencia } : {}),
    [CABECALHOS_VITRINE.host]: partes.host,
    [CABECALHOS_VITRINE.ip]: partes.ip,
    [CABECALHOS_VITRINE.momento]: partes.momento,
    [CABECALHOS_VITRINE.assinatura]: assinarVitrine(chave, partes),
  };
}
