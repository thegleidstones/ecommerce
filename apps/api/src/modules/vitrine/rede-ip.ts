import { isIPv6 } from 'node:net';

/** Os 8 grupos de 16 bits de um IPv6 válido (IPv4 no final vira dois grupos). */
function gruposIpv6(ip: string): number[] {
  let texto = ip.split('%')[0]!.toLowerCase();
  const ipv4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(texto);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map(Number) as [number, number, number, number];
    texto = `${texto.slice(0, ipv4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [inicio = '', fim] = texto.split('::');
  const antes = inicio ? inicio.split(':') : [];
  const depois = fim ? fim.split(':') : [];
  const zeros = fim === undefined ? [] : Array<string>(8 - antes.length - depois.length).fill('0');
  return [...antes, ...zeros, ...depois].map((g) => parseInt(g, 16));
}

/**
 * IP que não identifica o cliente: ausente, `0.0.0.0` (a loja não sabe o IP) ou da faixa
 * `0:0:0:0::/64` (`::`, `::1`, IPv4 compatível). Contar esses num balde só travaria a loja inteira.
 */
export function ipDesconhecido(ip: string | null | undefined): ip is null | undefined {
  if (!ip) return true;
  const rede = redeDoIp(ip);
  return rede === '0.0.0.0' || rede === '0:0:0:0::/64';
}

/**
 * Chave de limite para um IP: no IPv6 um cliente costuma ter um /64 inteiro e trocar de endereço à
 * vontade, então vale a rede. IPv4 (inclusive mapeado em IPv6, em qualquer forma) fica como está.
 */
export function redeDoIp(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const g = gruposIpv6(ip);
  // ::ffff:a.b.c.d e ::ffff:XXXX:YYYY são o mesmo IPv4.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return [g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff].join('.');
  }
  return `${g
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(':')}::/64`;
}
