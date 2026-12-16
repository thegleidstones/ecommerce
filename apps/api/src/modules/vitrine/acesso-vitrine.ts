import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { Publica } from '../../infra/auth/decoradores.js';
import { GuardVitrine } from './guard-vitrine.js';
import { METADADO_VITRINE } from './metadado-vitrine.js';

export { METADADO_VITRINE };

/**
 * Rota pública da vitrine: sem sessão, mas só pela loja (assinatura) e sempre com a loja do Host
 * no contexto. Use em todo controller /vitrine.
 */
export const AcessoVitrine = () =>
  applyDecorators(Publica(), SetMetadata(METADADO_VITRINE, true), UseGuards(GuardVitrine));
