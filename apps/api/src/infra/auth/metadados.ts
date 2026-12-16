import { SetMetadata } from '@nestjs/common';

export const METADADO_PUBLICA = 'acesso:publica';
export const METADADO_TIPO_ACESSO = 'acesso:tipo';
export const METADADO_PERMISSAO = 'acesso:permissao';
/** Rota que exige só a sessão do domínio (sem permissão de papel nem loja). */
export const METADADO_SO_SESSAO = 'acesso:so_sessao';

export type TipoAcesso = 'equipe' | 'lojista';

/** Rota sem autenticação (ex.: health checks). Tem de ser explícito: o padrão é negar. */
export const Publica = () => SetMetadata(METADADO_PUBLICA, true);
