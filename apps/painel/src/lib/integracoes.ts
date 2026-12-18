import {
  type AmbienteIntegracao,
  type ConectarIntegracaoCorpo,
  type IntegracaoConflito,
  integracaoConflitoSchema,
  type IntegracaoResposta,
  integracaoRespostaSchema,
  type ListaIntegracoesResposta,
  listaIntegracoesRespostaSchema,
  type ProvedorPagamentoNome,
} from '@ecommerce/contratos';
import type { ClienteApi } from './api';

/*
 * Tela Integrações (etapa 5, fatia 2; decisão 0008): chamadas tipadas às rotas de integração e as
 * regras puras que decidem selo, botões e mensagens. A API confere tudo de novo (só o dono gere).
 */

// ------------------------------------------------------------------- chamadas

export function listarIntegracoes(api: ClienteApi): Promise<ListaIntegracoesResposta> {
  return api.requisitar('/painel/integracoes', listaIntegracoesRespostaSchema);
}

/** Conecta o provedor ou troca as credenciais (a integração volta a não testada e inativa). */
export function conectarIntegracao(
  api: ClienteApi,
  provedor: ProvedorPagamentoNome,
  corpo: ConectarIntegracaoCorpo,
): Promise<IntegracaoResposta> {
  return api.requisitar(
    `/painel/integracoes/pagamento/${encodeURIComponent(provedor)}`,
    integracaoRespostaSchema,
    {
      metodo: 'PUT',
      corpo,
    },
  );
}

function acao(
  api: ClienteApi,
  provedor: string,
  nome: 'testar' | 'ativar' | 'desativar',
): Promise<IntegracaoResposta> {
  return api.requisitar(
    `/painel/integracoes/pagamento/${encodeURIComponent(provedor)}/${nome}`,
    integracaoRespostaSchema,
    { metodo: 'POST' },
  );
}

/** 202: o teste roda no worker; o resultado aparece no GET (ver `testeConcluido`). */
export function testarIntegracao(api: ClienteApi, provedor: string): Promise<IntegracaoResposta> {
  return acao(api, provedor, 'testar');
}

export function ativarIntegracao(api: ClienteApi, provedor: string): Promise<IntegracaoResposta> {
  return acao(api, provedor, 'ativar');
}

export function desativarIntegracao(
  api: ClienteApi,
  provedor: string,
): Promise<IntegracaoResposta> {
  return acao(api, provedor, 'desativar');
}

// ------------------------------------------------------------------- provedores

export interface CampoCredencial {
  /** Chave dentro de `credenciais` no corpo do PUT. */
  chave: string;
  rotulo: string;
  dica?: string;
}

export interface DescricaoProvedor {
  nome: string;
  descricao: string;
  /** Campos de credencial (sempre `type="password"`); vazio: o provedor não pede credencial. */
  campos: readonly CampoCredencial[];
  ambientes: readonly AmbienteIntegracao[];
}

/** O que a tela mostra de cada provedor. A fatia 3 acrescenta o Asaas aqui. */
export const CREDENCIAIS_PROVEDOR: Record<ProvedorPagamentoNome, DescricaoProvedor> = {
  falso: {
    nome: 'Pagamento de teste',
    descricao:
      'Aprova os pagamentos sem cobrar ninguém. Serve para experimentar a loja antes de ligar um provedor de verdade.',
    campos: [],
    ambientes: ['sandbox'],
  },
};

/** Nome amigável; provedor fora da lista (não mais disponível) aparece pelo identificador. */
export function nomeProvedor(provedor: string): string {
  return Object.hasOwn(CREDENCIAIS_PROVEDOR, provedor)
    ? CREDENCIAIS_PROVEDOR[provedor as ProvedorPagamentoNome].nome
    : provedor;
}

// ------------------------------------------------------------------- regras da tela

export type SituacaoIntegracao =
  'desconectada' | 'nao_testada' | 'testando' | 'falhou' | 'pronta' | 'ativa' | 'ativa_com_aviso';

/**
 * Situação do cartão. `testando` vem da tela (há um pedido de teste sem resultado): a API mantém o
 * status anterior até o worker responder.
 */
export function situacaoIntegracao(
  integracao: IntegracaoResposta | undefined,
  testando = false,
): SituacaoIntegracao {
  if (!integracao) return 'desconectada';
  if (testando) return 'testando';
  if (integracao.ativa) return integracao.statusConexao === 'falhou' ? 'ativa_com_aviso' : 'ativa';
  if (integracao.statusConexao === 'ok') return 'pronta';
  if (integracao.statusConexao === 'falhou') return 'falhou';
  return 'nao_testada';
}

/** O teste pedido terminou: `testadaEm` mudou desde o pedido. */
export function testeConcluido(
  antes: Pick<IntegracaoResposta, 'testadaEm'>,
  agora: Pick<IntegracaoResposta, 'testadaEm'> | undefined,
): boolean {
  return agora?.testadaEm != null && agora.testadaEm !== antes.testadaEm;
}

const MENSAGENS_ERRO_CONEXAO: Record<string, string> = {
  credenciais_ilegiveis:
    'Não foi possível ler as credenciais guardadas. Informe as credenciais de novo.',
  erro_desconhecido: 'O provedor respondeu de um jeito inesperado. Tente testar de novo.',
};

/** Texto da última falha do teste (o código já vem normalizado pela API). */
export function mensagemErroConexao(codigo: string): string {
  return MENSAGENS_ERRO_CONEXAO[codigo] ?? `Falha ao conectar (código ${codigo}).`;
}

const MENSAGENS_CONFLITO: Record<IntegracaoConflito['motivo'], string> = {
  conexao_nao_testada: 'Teste a conexão com sucesso antes de ativar.',
  em_andamento: 'Outra alteração nas integrações terminou antes. Confira a situação atual.',
};

/** Texto do 409 das rotas de integração (corpo fora do esperado: mensagem genérica). */
export function mensagemConflitoIntegracao(corpo: unknown): string {
  const conflito = integracaoConflitoSchema.safeParse(corpo);
  return conflito.success
    ? MENSAGENS_CONFLITO[conflito.data.motivo]
    : 'As integrações mudaram. Confira a situação atual.';
}
