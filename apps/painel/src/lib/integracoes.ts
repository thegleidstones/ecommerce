import {
  type AmbienteIntegracao,
  type ConectarIntegracaoCorpo,
  type IntegracaoConflito,
  integracaoConflitoSchema,
  type IntegracaoPagamentoResposta,
  integracaoPagamentoRespostaSchema,
  type ListaIntegracoesResposta,
  listaIntegracoesRespostaSchema,
  METODOS_PAGAMENTO,
  type MetodoPagamento,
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

/**
 * Integrações de pagamento da lista. O mesmo provedor (o falso) existe também no frete, que ainda
 * não tem tela (fatia 8b): toda busca por provedor parte daqui.
 */
export function integracoesDePagamento(
  lista: ListaIntegracoesResposta,
): IntegracaoPagamentoResposta[] {
  return lista.integracoes.filter((i) => i.categoria === 'pagamento');
}

/** Conecta o provedor ou troca as credenciais (a integração volta a não testada e inativa). */
export function conectarIntegracao(
  api: ClienteApi,
  provedor: ProvedorPagamentoNome,
  corpo: ConectarIntegracaoCorpo,
): Promise<IntegracaoPagamentoResposta> {
  return api.requisitar(
    `/painel/integracoes/pagamento/${encodeURIComponent(provedor)}`,
    integracaoPagamentoRespostaSchema,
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
): Promise<IntegracaoPagamentoResposta> {
  return api.requisitar(
    `/painel/integracoes/pagamento/${encodeURIComponent(provedor)}/${nome}`,
    integracaoPagamentoRespostaSchema,
    { metodo: 'POST' },
  );
}

/** 202: o teste roda no worker; o resultado aparece no GET (ver `testeConcluido`). */
export function testarIntegracao(
  api: ClienteApi,
  provedor: string,
): Promise<IntegracaoPagamentoResposta> {
  return acao(api, provedor, 'testar');
}

export function ativarIntegracao(
  api: ClienteApi,
  provedor: string,
): Promise<IntegracaoPagamentoResposta> {
  return acao(api, provedor, 'ativar');
}

export function desativarIntegracao(
  api: ClienteApi,
  provedor: string,
): Promise<IntegracaoPagamentoResposta> {
  return acao(api, provedor, 'desativar');
}

/**
 * Formas de pagamento aceitas pela integração (etapa 5, fatia 4a). Não exige novo teste; 400 se o
 * provedor não suportar alguma.
 */
export function alterarMetodos(
  api: ClienteApi,
  provedor: string,
  metodos: readonly MetodoPagamento[],
): Promise<IntegracaoPagamentoResposta> {
  return api.requisitar(
    `/painel/integracoes/pagamento/${encodeURIComponent(provedor)}/metodos`,
    integracaoPagamentoRespostaSchema,
    { metodo: 'PUT', corpo: { metodos: [...metodos] } },
  );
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
  /** Aviso ao lado da caixa do cartão (o que a conta no provedor precisa ter). */
  avisoCartao?: string;
}

/** O que a tela mostra de cada provedor. */
export const CREDENCIAIS_PROVEDOR: Record<ProvedorPagamentoNome, DescricaoProvedor> = {
  falso: {
    nome: 'Pagamento de teste',
    descricao:
      'Aprova os pagamentos sem cobrar ninguém. Serve para experimentar a loja antes de ligar um provedor de verdade.',
    campos: [],
    ambientes: ['sandbox'],
  },
  asaas: {
    nome: 'Asaas',
    descricao:
      'Recebe por Pix e cartão de crédito direto na sua conta do Asaas (o cartão é pago numa página segura do Asaas). Use o ambiente de testes (sandbox) para experimentar antes de vender.',
    campos: [
      {
        chave: 'chaveApi',
        rotulo: 'Chave de API',
        dica: 'No Asaas, em Integrações > Chaves de API. A chave do sandbox só funciona no ambiente de testes.',
      },
    ],
    ambientes: ['sandbox', 'producao'],
    avisoCartao: 'A conta do Asaas precisa ter cartão de crédito liberado.',
  },
};

/** Nome amigável; provedor fora da lista (não mais disponível) aparece pelo identificador. */
export function nomeProvedor(provedor: string): string {
  return Object.hasOwn(CREDENCIAIS_PROVEDOR, provedor)
    ? CREDENCIAIS_PROVEDOR[provedor as ProvedorPagamentoNome].nome
    : provedor;
}

// ------------------------------------------------------------------- regras da tela

/** Rótulos das formas de pagamento na tela Integrações. */
export const ROTULO_FORMA_PAGAMENTO: Record<MetodoPagamento, string> = {
  pix: 'Pix',
  cartao: 'Cartão de crédito',
};

/** Formas marcadas na ordem do contrato (a mesma em que a loja as mostra). */
export function ordenarMetodos(metodos: Iterable<MetodoPagamento>): MetodoPagamento[] {
  const marcados = new Set(metodos);
  return METODOS_PAGAMENTO.filter((metodo) => marcados.has(metodo));
}

/** As marcadas diferem das salvas (o botão salvar só aparece habilitado com mudança). */
export function metodosMudaram(
  salvos: readonly MetodoPagamento[],
  marcados: readonly MetodoPagamento[],
): boolean {
  const a = ordenarMetodos(salvos);
  const b = ordenarMetodos(marcados);
  return a.length !== b.length || a.some((metodo, i) => metodo !== b[i]);
}

export type SituacaoIntegracao =
  'desconectada' | 'nao_testada' | 'testando' | 'falhou' | 'pronta' | 'ativa' | 'ativa_com_aviso';

/**
 * Situação do cartão. `testando` vem da tela (há um pedido de teste sem resultado): a API mantém o
 * status anterior até o worker responder.
 */
export function situacaoIntegracao(
  integracao: IntegracaoPagamentoResposta | undefined,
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
  antes: Pick<IntegracaoPagamentoResposta, 'testadaEm'>,
  agora: Pick<IntegracaoPagamentoResposta, 'testadaEm'> | undefined,
): boolean {
  return agora?.testadaEm != null && agora.testadaEm !== antes.testadaEm;
}

const MENSAGENS_ERRO_CONEXAO: Record<string, string> = {
  credenciais_ilegiveis:
    'Não foi possível ler as credenciais guardadas. Informe as credenciais de novo.',
  erro_desconhecido: 'O provedor respondeu de um jeito inesperado. Tente testar de novo.',
  credenciais_invalidas:
    'O provedor recusou a chave. Confira se ela é do ambiente escolhido e informe de novo.',
  limite_provedor:
    'O provedor pediu para esperar um pouco. Tente testar de novo em alguns minutos.',
  provedor_indisponivel: 'O provedor não respondeu agora. Tente testar de novo em alguns minutos.',
  requisicao_recusada: 'O provedor recusou o pedido. Confira os dados da sua conta no provedor.',
  resposta_invalida: 'O provedor respondeu de um jeito inesperado. Tente testar de novo.',
  webhooks_esgotados: 'Sua conta do Asaas já tem 10 webhooks. Apague um no Asaas e teste de novo.',
};

/** Texto da última falha do teste (o código já vem normalizado pela API). */
export function mensagemErroConexao(codigo: string): string {
  return MENSAGENS_ERRO_CONEXAO[codigo] ?? `Falha ao conectar (código ${codigo}).`;
}

const MENSAGENS_CONFLITO: Record<IntegracaoConflito['motivo'], string> = {
  conexao_nao_testada: 'Teste a conexão com sucesso antes de ativar.',
  cotacao_indisponivel: 'Este provedor de frete ainda não pode ser ativado.',
  reautorizar: 'A autorização não vale mais. Conecte de novo.',
  em_andamento: 'Outra alteração nas integrações terminou antes. Confira a situação atual.',
};

/** Texto do 409 das rotas de integração (corpo fora do esperado: mensagem genérica). */
export function mensagemConflitoIntegracao(corpo: unknown): string {
  const conflito = integracaoConflitoSchema.safeParse(corpo);
  return conflito.success
    ? MENSAGENS_CONFLITO[conflito.data.motivo]
    : 'As integrações mudaram. Confira a situação atual.';
}
