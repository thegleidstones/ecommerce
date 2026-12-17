import { hkdfSync } from 'node:crypto';

/** Subchave por finalidade (HKDF), para uma mesma chave configurada não servir a dois usos. */
export function subchave(chave: Buffer, finalidade: string): Buffer {
  return Buffer.from(hkdfSync('sha256', chave, Buffer.alloc(0), finalidade, 32));
}
