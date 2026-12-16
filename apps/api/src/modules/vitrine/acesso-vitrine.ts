import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { Publica } from '../../infra/auth/decoradores.js';
import { GuardVitrine } from './guard-vitrine.js';

/** Marca as rotas da vitrine (a suíte de isolamento confere que todas passam pelo GuardVitrine). */
export const METADADO_VITRINE = 'acesso:vitrine';

/**
 * Rota pública da vitrine: sem sessão, mas só pela loja (assinatura) e sempre com a loja do Host
 * no contexto. Use em todo controller /vitrine.
 */
export const AcessoVitrine = () =>
  applyDecorators(Publica(), SetMetadata(METADADO_VITRINE, true), UseGuards(GuardVitrine));
