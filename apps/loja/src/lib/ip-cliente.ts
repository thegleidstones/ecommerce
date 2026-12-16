import { isIP } from 'node:net';

/** IP repassado à API quando não dá para saber o do cliente (sem proxy confiável na frente). */
export const IP_DESCONHECIDO = '0.0.0.0';

/**
 * IP do cliente a partir do X-Forwarded-For, contando `saltos` proxies confiáveis a partir da
 * direita (o último é o que falou com a loja). Os itens mais à esquerda são do cliente e podem
 * ser forjados: por isso nunca se lê o primeiro. Sem proxy configurado (0), ou com valor inválido,
 * devolve `IP_DESCONHECIDO`.
 */
export function ipDoCliente(encaminhadoPara: string | null, saltos: number): string {
  if (saltos < 1 || !encaminhadoPara) return IP_DESCONHECIDO;
  const lista = encaminhadoPara
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const candidato = lista[lista.length - saltos];
  if (!candidato) return IP_DESCONHECIDO;
  // "::ffff:1.2.3.4" fica como está (é IPv6 válido); colchetes e porta não são aceitos.
  return isIP(candidato) === 0 ? IP_DESCONHECIDO : candidato;
}
