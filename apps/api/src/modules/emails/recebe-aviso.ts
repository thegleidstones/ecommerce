import { lojistaPode, type PapelLojista } from '@ecommerce/contratos';
import type { TipoAvisoLojista } from '../../infra/filas/filas.js';

/** Suspensão e reativação são assunto do dono com a plataforma; os demais avisos, da permissão. */
export function recebeAviso(papel: PapelLojista, aviso: TipoAvisoLojista): boolean {
  if (aviso === 'loja_suspensa' || aviso === 'loja_reativada') return papel === 'dono';
  return lojistaPode(papel, 'avisos.receber');
}
