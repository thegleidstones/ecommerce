import type { PapelEquipe, PermissaoLojista } from '@ecommerce/contratos';

/** O que o guard sabe da requisição da equipe a uma rota do painel do lojista. */
export interface PedidoAcessoAssistido {
  usuarioId: string;
  tenantId: string;
  /** Valor do cabeçalho x-acesso-assistido, como veio. */
  acessoId: string;
  /** Permissão exigida pela rota. */
  permissao: PermissaoLojista | undefined;
  /** Método e rota, sem os parâmetros preenchidos. */
  alvo: string;
  /** Id do recurso no caminho, se houver. */
  recurso: string | null;
  requestId: string | null;
  ip: string | null;
}

export type ResultadoAcessoAssistido =
  | { permitido: true; acessoId: string; papel: PapelEquipe }
  | { permitido: false; motivo: 'acesso_encerrado' | 'sem_permissao' };

/**
 * Confere o acesso e grava a auditoria antes de a rota responder; se não gravar, falha. Só a
 * interface fica aqui: a implementação usa o papel "plataforma", exclusivo de src/modules/master-*.
 */
export interface VerificadorAcessoAssistido {
  verificar(pedido: PedidoAcessoAssistido): Promise<ResultadoAcessoAssistido>;
}

export const VERIFICADOR_ACESSO_ASSISTIDO = Symbol('VERIFICADOR_ACESSO_ASSISTIDO');
