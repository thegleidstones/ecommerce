import { createHmac, randomInt } from 'node:crypto';
import { QUANTIDADE_CODIGOS_RECUPERACAO } from '@ecommerce/contratos';
import { Secret, TOTP } from 'otpauth';

const PERIODO = 30;
const EMISSOR = 'Plataforma Master';

function criarTotp(segredoBase32: string, rotulo = 'equipe'): TOTP {
  return new TOTP({
    issuer: EMISSOR,
    label: rotulo,
    algorithm: 'SHA1',
    digits: 6,
    period: PERIODO,
    secret: Secret.fromBase32(segredoBase32),
  });
}

/** Segredo novo (160 bits) e a URI para o aplicativo autenticador. */
export function novoSegredoTotp(rotulo: string): { segredo: string; uri: string } {
  const segredo = new Secret({ size: 20 }).base32;
  return { segredo, uri: criarTotp(segredo, rotulo).toString() };
}

/**
 * Confere o código com tolerância de um período para cada lado e devolve o passo (contador de
 * 30 s) que ele representa, ou null. Quem chama só aceita passo maior que o último usado (sem replay).
 */
export function passoDoCodigo(
  segredoBase32: string,
  codigo: string,
  agora = Date.now(),
): number | null {
  const delta = criarTotp(segredoBase32).validate({ token: codigo, timestamp: agora, window: 1 });
  if (delta === null) return null;
  return Math.floor(agora / 1000 / PERIODO) + delta;
}

const ALFABETO = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Códigos de recuperação no formato xxxxx-xxxxx (cerca de 49 bits cada). */
export function gerarCodigosRecuperacao(): string[] {
  const parte = () =>
    Array.from({ length: 5 }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');
  return Array.from({ length: QUANTIDADE_CODIGOS_RECUPERACAO }, () => `${parte()}-${parte()}`);
}

/** Guardado só o HMAC do código (a chave fica fora do banco): o vazamento da tabela não basta. */
export function hashCodigoRecuperacao(chaveHmac: Buffer, codigo: string): string {
  return createHmac('sha256', chaveHmac)
    .update(`recuperacao:${codigo.toLowerCase()}`)
    .digest('hex');
}
