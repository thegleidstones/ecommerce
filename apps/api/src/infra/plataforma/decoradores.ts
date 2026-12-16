import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import type { PermissaoEquipe } from '@ecommerce/contratos';
import { METADADO_PERMISSAO, METADADO_TIPO_ACESSO, type TipoAcesso } from '../auth/metadados.js';
import { GuardEquipe } from './guard-equipe.js';

/** Rota do Master: exige sessão da equipe, usuário ativo e a permissão do papel. */
export const AcessoEquipe = (permissao: PermissaoEquipe) =>
  applyDecorators(
    SetMetadata(METADADO_TIPO_ACESSO, 'equipe' satisfies TipoAcesso),
    SetMetadata(METADADO_PERMISSAO, permissao),
    UseGuards(GuardEquipe),
  );
