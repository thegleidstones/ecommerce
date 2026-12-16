import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import type { PermissaoLojista } from '@ecommerce/contratos';
import { GuardLojista } from './guard-lojista.js';
import { METADADO_PERMISSAO, METADADO_TIPO_ACESSO, type TipoAcesso } from './metadados.js';

export { Publica } from './metadados.js';

/** Rota do painel do lojista: exige sessão de lojista, vínculo com a loja pedida e a permissão. */
export const AcessoLojista = (permissao: PermissaoLojista) =>
  applyDecorators(
    SetMetadata(METADADO_TIPO_ACESSO, 'lojista' satisfies TipoAcesso),
    SetMetadata(METADADO_PERMISSAO, permissao),
    UseGuards(GuardLojista),
  );
