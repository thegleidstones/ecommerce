import type { AcaoHistoricoLoja } from '@ecommerce/contratos';
import { auditoriaLoja, auditoriaPlataforma } from '../banco/schema/index.js';
import type { Transacao } from '../banco/transacao.js';
import type { DadosContexto } from '../contexto/contexto.js';

/**
 * Chaves aceitas em `dados` da auditoria: só nomes de campos, ids, estados e contagens.
 * Dado pessoal (e-mail, documento, termo de busca) nunca entra; chave fora da lista é erro.
 */
const CHAVES_PERMITIDAS = new Set([
  'campos',
  'status_anterior',
  'status_novo',
  'busca_tipo',
  'total',
  'pagina',
  'motivo',
  'evento_id',
  'metodo',
  'versao',
  'revisao',
  'logo_removido',
  'banners_removidos',
  // Integrações (decisão 0008): nunca credencial nem dica, só o que identifica a integração.
  'categoria',
  'provedor',
  'ambiente',
  // Formas de pagamento aceitas da integração (etapa 5, fatia 4a): só os nomes dos métodos.
  'metodos',
  // Etiqueta de envio (etapa 5, fatia 8d): `nfe` ou `declaracao`, nunca a chave da NF-e.
  'documento_tipo',
  // Contato da loja (etapa 6, fatia 2b): `definido`, `alterado` ou `removido`, nunca o e-mail.
  'mudanca',
  // Equipe do Master (etapa 7, fatia 3): só o nome do papel.
  'papel',
  'papel_anterior',
  // Problemas do outbox (etapa 7, fatia 4): tipo do evento e id da loja, nunca os dados do evento.
  'tipo',
  'loja_id',
  // Acesso assistido (etapa 7, fatia 5a): id do acesso (só na plataforma) e do recurso da rota.
  'acesso_id',
  'recurso',
]);

export type DadosAuditoria = Record<string, string | number | boolean | null | string[]>;

export class ChaveAuditoriaNaoPermitidaError extends Error {
  constructor(chave: string) {
    super(`Chave não permitida nos dados da auditoria: ${chave}`);
    this.name = 'ChaveAuditoriaNaoPermitidaError';
  }
}

export class ValorAuditoriaNaoPermitidoError extends Error {
  constructor(chave: string) {
    // Só a chave: o valor recusado pode ser justamente o dado pessoal.
    super(`Valor não permitido nos dados da auditoria: ${chave}`);
    this.name = 'ValorAuditoriaNaoPermitidoError';
  }
}

/**
 * Textos são só identificadores (nomes de campo, estados, motivos codificados, ids): sem espaço,
 * "@" ou dígitos soltos de documento. Isso barra e-mail, nome, CPF e termo de busca nos valores.
 */
const IDENTIFICADOR = /^[a-z][a-z0-9_.:-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_ITENS_LISTA = 50;

function textoPermitido(valor: string): boolean {
  return IDENTIFICADOR.test(valor) || UUID.test(valor);
}

function valorPermitido(valor: unknown): boolean {
  if (valor === null || typeof valor === 'boolean') return true;
  if (typeof valor === 'number') return Number.isFinite(valor);
  if (typeof valor === 'string') return textoPermitido(valor);
  if (Array.isArray(valor)) {
    return (
      valor.length <= MAX_ITENS_LISTA &&
      valor.every((item) => typeof item === 'string' && textoPermitido(item))
    );
  }
  return false;
}

export function validarDadosAuditoria(dados: DadosAuditoria): DadosAuditoria {
  for (const [chave, valor] of Object.entries(dados)) {
    if (!CHAVES_PERMITIDAS.has(chave)) throw new ChaveAuditoriaNaoPermitidaError(chave);
    if (!valorPermitido(valor)) throw new ValorAuditoriaNaoPermitidoError(chave);
  }
  return dados;
}

/** Quem fez e de onde: vem do contexto da requisição (ou é montado pelo guard, antes dele). */
export interface AutorRegistro {
  atorTipo: 'lojista' | 'equipe' | 'sistema';
  atorId: string | null;
  requestId: string | null;
  ip: string | null;
}

export function autorDoContexto(contexto: DadosContexto | undefined): AutorRegistro {
  const ator = contexto?.ator ?? null;
  return {
    // O visitante da vitrine não tem identidade: o que ele dispara fica como "sistema".
    atorTipo: !ator || ator.tipo === 'visitante' ? 'sistema' : ator.tipo,
    atorId: ator?.id ?? null,
    requestId: contexto?.requestId ?? null,
    ip: contexto?.ip ?? null,
  };
}

export interface RegistroAuditoria {
  acao: string;
  alvo?: string | null;
  dados?: DadosAuditoria;
}

/** Só ações da lista do contrato: cada uma tem um texto na tela do histórico. */
export interface RegistroHistoricoLoja extends RegistroAuditoria {
  acao: AcaoHistoricoLoja;
}

/** Grava no histórico da loja, na mesma transação da ação (a transação já tem a loja definida). */
export async function registrarAuditoriaLoja(
  tx: Transacao,
  autor: AutorRegistro,
  tenantId: string,
  registro: RegistroHistoricoLoja,
): Promise<void> {
  await tx.insert(auditoriaLoja).values({
    tenantId,
    ...autor,
    acao: registro.acao,
    alvo: registro.alvo ?? null,
    dados: validarDadosAuditoria(registro.dados ?? {}),
  });
}

/** Grava na auditoria da plataforma (só pelo papel "plataforma"). */
export async function registrarAuditoriaPlataforma(
  tx: Transacao,
  autor: AutorRegistro,
  registro: RegistroAuditoria,
): Promise<void> {
  await tx.insert(auditoriaPlataforma).values({
    ...autor,
    acao: registro.acao,
    alvo: registro.alvo ?? null,
    dados: validarDadosAuditoria(registro.dados ?? {}),
  });
}
