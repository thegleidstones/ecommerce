import {
  type AmbienteIntegracao,
  type AutorizacaoFreteResposta,
  autorizacaoFreteRespostaSchema,
  type CategoriaIntegracao,
  type ConcluirAutorizacaoFrete,
  type ConectarIntegracaoCorpo,
  type IntegracaoConflito,
  integracaoConflitoSchema,
  type IntegracaoFreteResposta,
  integracaoFreteRespostaSchema,
  type IntegracaoPagamentoResposta,
  integracaoPagamentoRespostaSchema,
  type IntegracaoResposta,
  type ListaIntegracoesResposta,
  listaIntegracoesRespostaSchema,
  METODOS_PAGAMENTO,
  type MetodoPagamento,
  type ProvedorFreteNome,
  type ProvedorPagamentoNome,
} from '@ecommerce/contratos';
import type { z } from 'zod';
import type { ClienteApi } from './api';

/*
 * Tela Integrações (etapa 5, fatias 2 e 8b; decisões 0008 e 0009): chamadas tipadas às rotas de
 * integração e as regras puras que decidem selo, botões e mensagens. A API confere tudo de novo
 * (só o dono gere). O mesmo provedor (o falso) existe nas duas categorias: toda busca e todo
 * caminho levam a categoria.
 */

/** Resposta de uma integração da categoria. */
export type IntegracaoDe<C extends CategoriaIntegracao> = C extends 'pagamento'
  ? IntegracaoPagamentoResposta
  : IntegracaoFreteResposta;

const RESPOSTA = {
  pagamento: integracaoPagamentoRespostaSchema,
  frete: integracaoFreteRespostaSchema,
} as const;

function respostaDe<C extends CategoriaIntegracao>(categoria: C) {
  return RESPOSTA[categoria] as unknown as z.ZodType<IntegracaoDe<C>>;
}

const caminho = (categoria: CategoriaIntegracao, provedor: string) =>
  `/painel/integracoes/${categoria}/${encodeURIComponent(provedor)}`;

// ------------------------------------------------------------------- chamadas

export function listarIntegracoes(api: ClienteApi): Promise<ListaIntegracoesResposta> {
  return api.requisitar('/painel/integracoes', listaIntegracoesRespostaSchema);
}

/** Integrações de pagamento da lista. */
export function integracoesDePagamento(
  lista: ListaIntegracoesResposta,
): IntegracaoPagamentoResposta[] {
  return lista.integracoes.filter((i) => i.categoria === 'pagamento');
}

/** Integrações de frete da lista (fatia 8b). */
export function integracoesDeFrete(lista: ListaIntegracoesResposta): IntegracaoFreteResposta[] {
  return lista.integracoes.filter((i) => i.categoria === 'frete');
}

/** As integrações da categoria. */
export function integracoesDaCategoria<C extends CategoriaIntegracao>(
  lista: ListaIntegracoesResposta,
  categoria: C,
): IntegracaoDe<C>[] {
  return (
    categoria === 'pagamento' ? integracoesDePagamento(lista) : integracoesDeFrete(lista)
  ) as IntegracaoDe<C>[];
}

/**
 * Conecta o provedor ou troca as credenciais (a integração volta a não testada e inativa). No
 * frete, só o falso: o Melhor Envio conecta pela autorização (`autorizarFrete`).
 */
export function conectarIntegracao<C extends CategoriaIntegracao>(
  api: ClienteApi,
  categoria: C,
  provedor: C extends 'pagamento' ? ProvedorPagamentoNome : 'falso',
  corpo: ConectarIntegracaoCorpo,
): Promise<IntegracaoDe<C>> {
  return api.requisitar(caminho(categoria, provedor), respostaDe(categoria), {
    metodo: 'PUT',
    corpo,
  });
}

function acao<C extends CategoriaIntegracao>(
  api: ClienteApi,
  categoria: C,
  provedor: string,
  nome: 'testar' | 'ativar' | 'desativar',
): Promise<IntegracaoDe<C>> {
  return api.requisitar(`${caminho(categoria, provedor)}/${nome}`, respostaDe(categoria), {
    metodo: 'POST',
  });
}

/** 202: o teste roda no worker; o resultado aparece no GET (ver `testeConcluido`). */
export function testarIntegracao<C extends CategoriaIntegracao>(
  api: ClienteApi,
  categoria: C,
  provedor: string,
): Promise<IntegracaoDe<C>> {
  return acao(api, categoria, provedor, 'testar');
}

export function ativarIntegracao<C extends CategoriaIntegracao>(
  api: ClienteApi,
  categoria: C,
  provedor: string,
): Promise<IntegracaoDe<C>> {
  return acao(api, categoria, provedor, 'ativar');
}

export function desativarIntegracao<C extends CategoriaIntegracao>(
  api: ClienteApi,
  categoria: C,
  provedor: string,
): Promise<IntegracaoDe<C>> {
  return acao(api, categoria, provedor, 'desativar');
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
    `${caminho('pagamento', provedor)}/metodos`,
    integracaoPagamentoRespostaSchema,
    { metodo: 'PUT', corpo: { metodos: [...metodos] } },
  );
}

const MELHOR_ENVIO = caminho('frete', 'melhor_envio');

/** Página do Melhor Envio em que o dono autoriza a plataforma (fatia 8a). */
export function autorizarFrete(
  api: ClienteApi,
  ambiente: AmbienteIntegracao,
): Promise<AutorizacaoFreteResposta> {
  return api.requisitar(`${MELHOR_ENVIO}/autorizar`, autorizacaoFreteRespostaSchema, {
    metodo: 'POST',
    corpo: { ambiente },
  });
}

/** Manda o que voltou na URL de retorno: a API troca o código pelos tokens. */
export function concluirAutorizacaoFrete(
  api: ClienteApi,
  corpo: ConcluirAutorizacaoFrete,
): Promise<IntegracaoFreteResposta> {
  return api.requisitar(`${MELHOR_ENVIO}/concluir`, integracaoFreteRespostaSchema, {
    metodo: 'POST',
    corpo,
  });
}

/** Apaga os tokens guardados e desativa (fatia 8b). Não revoga nada no Melhor Envio. */
export function desconectarFrete(api: ClienteApi): Promise<IntegracaoFreteResposta> {
  return api.requisitar(`${MELHOR_ENVIO}/desconectar`, integracaoFreteRespostaSchema, {
    metodo: 'POST',
  });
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
  /** Conecta pela autorização na conta do provedor (OAuth), não por formulário. */
  porAutorizacao?: true;
  /** Conecta e testa, mas ainda não ativa: o texto explica no lugar do botão "Ativar". */
  ativacaoIndisponivel?: string;
  /** Aviso ao lado da caixa do cartão (o que a conta no provedor precisa ter). */
  avisoCartao?: string;
}

/** O que a tela mostra de cada provedor, por categoria. */
export const DESCRICOES_PROVEDOR: {
  pagamento: Record<ProvedorPagamentoNome, DescricaoProvedor>;
  frete: Record<ProvedorFreteNome, DescricaoProvedor>;
} = {
  pagamento: {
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
  },
  frete: {
    falso: {
      nome: 'Frete de teste',
      descricao:
        'Cobra o mesmo valor para qualquer CEP. Serve para experimentar a loja antes de ligar um provedor de verdade.',
      campos: [],
      ambientes: ['sandbox'],
    },
    melhor_envio: {
      nome: 'Melhor Envio',
      descricao:
        'Calcula o frete das transportadoras do Melhor Envio e, depois, gera as etiquetas. Você entra na sua conta do Melhor Envio e autoriza a loja.',
      campos: [],
      ambientes: ['sandbox', 'producao'],
      porAutorizacao: true,
      // Até a fatia 8c (cotação): a API responde 409 cotacao_indisponivel.
      ativacaoIndisponivel:
        'A ativação do Melhor Envio chega junto com o cálculo do frete no checkout. Por enquanto, deixe a conexão testada e os dados de envio preenchidos.',
    },
  },
};

/** Descrição do provedor da categoria; null se a tela não o conhece. */
export function descricaoProvedor(
  categoria: CategoriaIntegracao,
  provedor: string,
): DescricaoProvedor | null {
  const descricoes: Record<string, DescricaoProvedor> = DESCRICOES_PROVEDOR[categoria];
  return Object.hasOwn(descricoes, provedor) ? descricoes[provedor]! : null;
}

/** Nome amigável; provedor fora da lista (não mais disponível) aparece pelo identificador. */
export function nomeProvedor(categoria: CategoriaIntegracao, provedor: string): string {
  return descricaoProvedor(categoria, provedor)?.nome ?? provedor;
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
  | 'desconectada'
  | 'nao_testada'
  | 'testando'
  | 'falhou'
  | 'reautorizar'
  | 'pronta'
  | 'ativa'
  | 'ativa_com_aviso';

/**
 * Situação do cartão. `testando` vem da tela (há um pedido de teste sem resultado): a API mantém o
 * status anterior até o worker responder. Sem as credenciais que o provedor exige (desconectada
 * pela fatia 8b), a linha existe mas conta como não conectada.
 */
export function situacaoIntegracao(
  integracao: IntegracaoResposta | undefined,
  testando = false,
): SituacaoIntegracao {
  if (!integracao?.configurada) return 'desconectada';
  if (testando) return 'testando';
  if (integracao.ativa) return integracao.statusConexao === 'falhou' ? 'ativa_com_aviso' : 'ativa';
  if (integracao.erroCodigo === 'reautorizar') return 'reautorizar';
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
  credenciais_invalidas:
    'O provedor recusou a chave. Confira se ela é do ambiente escolhido e informe de novo.',
  limite_provedor:
    'O provedor pediu para esperar um pouco. Tente testar de novo em alguns minutos.',
  provedor_indisponivel: 'O provedor não respondeu agora. Tente testar de novo em alguns minutos.',
  requisicao_recusada: 'O provedor recusou o pedido. Confira os dados da sua conta no provedor.',
  resposta_invalida: 'O provedor respondeu de um jeito inesperado. Tente testar de novo.',
  webhooks_esgotados: 'Sua conta do Asaas já tem 10 webhooks. Apague um no Asaas e teste de novo.',
};

/** No frete não há chave digitada: a conexão é a autorização no Melhor Envio (fatia 8b). */
const MENSAGENS_ERRO_FRETE: Record<string, string> = {
  credenciais_invalidas: 'O Melhor Envio recusou o acesso da loja. Conecte de novo.',
  credenciais_ilegiveis: 'Não foi possível ler a autorização guardada. Conecte de novo.',
  reautorizar:
    'A autorização no Melhor Envio venceu ou foi cancelada. Conecte de novo para continuar.',
  aplicativo_recusado:
    'O Melhor Envio recusou o acesso da plataforma. Tente de novo mais tarde; se continuar, fale com o suporte.',
};

/** Texto da última falha do teste (o código já vem normalizado pela API). */
export function mensagemErroConexao(
  codigo: string,
  categoria: CategoriaIntegracao = 'pagamento',
): string {
  const proprias = categoria === 'frete' ? MENSAGENS_ERRO_FRETE : {};
  return (
    proprias[codigo] ?? MENSAGENS_ERRO_CONEXAO[codigo] ?? `Falha ao conectar (código ${codigo}).`
  );
}

const MENSAGENS_CONFLITO: Record<IntegracaoConflito['motivo'], string> = {
  conexao_nao_testada: 'Teste a conexão com sucesso antes de ativar.',
  remetente_incompleto: 'Preencha os dados de envio da loja antes de ativar o frete.',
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
