import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import {
  CABECALHOS_VITRINE,
  textoAssinaturaVitrine,
  VALIDADE_ASSINATURA_VITRINE_MS,
} from '@ecommerce/contratos';

export interface OrigemVitrine {
  host: string;
  ip: string;
}

type Cabecalhos = Record<string, string | string[] | undefined>;

function cabecalho(cabecalhos: Cabecalhos, nome: string): string | null {
  const valor = cabecalhos[nome];
  return typeof valor === 'string' && valor.length > 0 ? valor : null;
}

export function assinarVitrine(
  chave: Buffer,
  partes: Parameters<typeof textoAssinaturaVitrine>[0],
): string {
  return createHmac('sha256', chave).update(textoAssinaturaVitrine(partes)).digest('hex');
}

/**
 * Confere a assinatura que a loja (BFF) põe em cada chamada /vitrine. Devolve o Host e o IP do
 * cliente só se a assinatura confere e o momento está dentro da validade; senão, null.
 * Comparação em tempo constante.
 */
export function conferirAssinaturaVitrine(
  chave: Buffer,
  cabecalhos: Cabecalhos,
  metodo: string,
  caminho: string,
  agora: number,
): OrigemVitrine | null {
  const host = cabecalho(cabecalhos, CABECALHOS_VITRINE.host);
  const ip = cabecalho(cabecalhos, CABECALHOS_VITRINE.ip);
  const momento = cabecalho(cabecalhos, CABECALHOS_VITRINE.momento);
  const assinatura = cabecalho(cabecalhos, CABECALHOS_VITRINE.assinatura);
  if (!host || !ip || !momento || !assinatura) return null;
  if (host.length > 253 || isIP(ip) === 0 || !/^\d{1,16}$/.test(momento)) return null;
  if (Math.abs(agora - Number(momento)) > VALIDADE_ASSINATURA_VITRINE_MS) return null;
  if (!/^[0-9a-f]{64}$/.test(assinatura)) return null;

  let esperada: string;
  try {
    esperada = assinarVitrine(chave, { momento, metodo, caminho, host, ip });
  } catch {
    return null;
  }
  const iguais = timingSafeEqual(Buffer.from(esperada, 'hex'), Buffer.from(assinatura, 'hex'));
  return iguais ? { host, ip } : null;
}
