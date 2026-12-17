import { SetMetadata } from '@nestjs/common';

export const METADADO_PUBLICA = 'acesso:publica';
export const METADADO_TIPO_ACESSO = 'acesso:tipo';
export const METADADO_PERMISSAO = 'acesso:permissao';
/** Rota que exige só a sessão do domínio (sem permissão de papel nem loja). */
export const METADADO_SO_SESSAO = 'acesso:so_sessao';

export type TipoAcesso = 'equipe' | 'lojista';

/**
 * Webhook de provedor (fatia 4b): POST de servidor para servidor, sem Origin, autenticado pela
 * assinatura do provedor. O GuardOrigem só abre a exceção com o metadado E o caminho /webhooks/.
 */
export const METADADO_WEBHOOK = 'acesso:webhook';
export const Webhook = () => SetMetadata(METADADO_WEBHOOK, true);

/** Rota sem autenticação (ex.: health checks). Tem de ser explícito: o padrão é negar. */
export const Publica = () => SetMetadata(METADADO_PUBLICA, true);
