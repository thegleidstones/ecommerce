import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import {
  CABECALHOS_VITRINE,
  chaveIdempotenciaSchema,
  RESUMO_CORPO_VAZIO,
  textoAssinaturaVitrine,
  tokenCarrinhoSchema,
  VALIDADE_ASSINATURA_VITRINE_MS,
} from '@ecommerce/contratos';

export interface OrigemVitrine {
  host: string;
  ip: string;
  /** Token do carrinho do visitante, se a loja enviou (formato já conferido). */
  carrinho: string | null;
  /** Idempotency-Key assinada (v3), se a loja enviou (formato de UUID já conferido). */
  idempotencia: string | null;
}

type Cabecalhos = Record<string, string | string[] | undefined>;

function cabecalho(cabecalhos: Cabecalhos, nome: string): string | null {
  const valor = cabecalhos[nome];
  return typeof valor === 'string' && valor.length > 0 ? valor : null;
}

/** SHA-256 (hex) dos bytes exatos do corpo; sem corpo, o resumo do vazio. */
export function resumoCorpo(corpo: Buffer | undefined): string {
  if (!corpo || corpo.length === 0) return RESUMO_CORPO_VAZIO;
  return createHash('sha256').update(corpo).digest('hex');
}

export function assinarVitrine(
  chave: Buffer,
  partes: Parameters<typeof textoAssinaturaVitrine>[0],
): string {
  return createHmac('sha256', chave).update(textoAssinaturaVitrine(partes)).digest('hex');
}

/**
 * Confere a assinatura que a loja (BFF) põe em cada chamada /vitrine. Devolve o Host, o IP do
 * cliente, o token do carrinho e a chave de idempotência só se a assinatura confere (inclusive o corpo bruto) e o momento
 * está dentro da validade; senão, null. Comparação em tempo constante.
 */
export function conferirAssinaturaVitrine(
  chave: Buffer,
  cabecalhos: Cabecalhos,
  requisicao: { metodo: string; caminho: string; corpo: Buffer | undefined },
  agora: number,
): OrigemVitrine | null {
  const host = cabecalho(cabecalhos, CABECALHOS_VITRINE.host);
  const ip = cabecalho(cabecalhos, CABECALHOS_VITRINE.ip);
  const momento = cabecalho(cabecalhos, CABECALHOS_VITRINE.momento);
  const assinatura = cabecalho(cabecalhos, CABECALHOS_VITRINE.assinatura);
  const carrinho = cabecalho(cabecalhos, CABECALHOS_VITRINE.carrinho);
  const idempotencia = cabecalho(cabecalhos, CABECALHOS_VITRINE.idempotencia);
  if (!host || !ip || !momento || !assinatura) return null;
  if (host.length > 253 || isIP(ip) === 0 || !/^\d{1,16}$/.test(momento)) return null;
  if (Math.abs(agora - Number(momento)) > VALIDADE_ASSINATURA_VITRINE_MS) return null;
  if (!/^[0-9a-f]{64}$/.test(assinatura)) return null;
  if (carrinho !== null && !tokenCarrinhoSchema.safeParse(carrinho).success) return null;
  if (idempotencia !== null && !chaveIdempotenciaSchema.safeParse(idempotencia).success) {
    return null;
  }

  let esperada: string;
  try {
    esperada = assinarVitrine(chave, {
      momento,
      metodo: requisicao.metodo,
      caminho: requisicao.caminho,
      host,
      ip,
      corpo: resumoCorpo(requisicao.corpo),
      carrinho: carrinho ?? '',
      idempotencia: idempotencia ?? '',
    });
  } catch {
    return null;
  }
  const iguais = timingSafeEqual(Buffer.from(esperada, 'hex'), Buffer.from(assinatura, 'hex'));
  return iguais ? { host, ip, carrinho, idempotencia } : null;
}
