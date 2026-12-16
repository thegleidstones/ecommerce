import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import type { PermissaoLojista } from '@ecommerce/contratos';
import { GuardLojista } from './guard-lojista.js';
import { GuardSessaoLojista } from './guard-sessao-lojista.js';
import {
  METADADO_PERMISSAO,
  METADADO_SO_SESSAO,
  METADADO_TIPO_ACESSO,
  type TipoAcesso,
} from './metadados.js';

export { Publica } from './metadados.js';

/** Rota do painel do lojista: exige sessão de lojista, vínculo com a loja pedida e a permissão. */
export const AcessoLojista = (permissao: PermissaoLojista) =>
  applyDecorators(
    SetMetadata(METADADO_TIPO_ACESSO, 'lojista' satisfies TipoAcesso),
    SetMetadata(METADADO_PERMISSAO, permissao),
    UseGuards(GuardLojista),
  );

/** Rota do lojista que exige só a sessão, sem loja e sem permissão (ex.: dados da própria sessão). */
export const SessaoLojista = () =>
  applyDecorators(
    SetMetadata(METADADO_TIPO_ACESSO, 'lojista' satisfies TipoAcesso),
    SetMetadata(METADADO_SO_SESSAO, true),
    UseGuards(GuardSessaoLojista),
  );
