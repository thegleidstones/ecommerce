import {
  concluirAutorizacaoFreteSchema,
  type ConcluirAutorizacaoFrete,
  contingenciaFreteSchema,
  type FreteLoja,
  type FreteLojaResposta,
  freteLojaRespostaSchema,
  postagemDiasSchema,
  remetenteFreteSchema,
} from '@ecommerce/contratos';
import { z } from 'zod';
import type { ClienteApi } from './api';

/*
 * Frete no painel (etapa 5, fatia 8b; decisão 0009): dados de envio da loja (remetente,
 * contingência e dias para postar) e a leitura do retorno da autorização do Melhor Envio.
 */

// ------------------------------------------------------------------- dados de envio

export function lerDadosEnvio(api: ClienteApi): Promise<FreteLojaResposta> {
  return api.requisitar('/painel/frete', freteLojaRespostaSchema);
}

/** Grava o conjunto inteiro (remetente e contingência). */
export function salvarDadosEnvio(api: ClienteApi, corpo: FreteLoja): Promise<FreteLojaResposta> {
  return api.requisitar('/painel/frete', freteLojaRespostaSchema, { metodo: 'PUT', corpo });
}

/** Complemento e inscrição estadual vazios não vão para a API (a inscrição vazia é inválida). */
function semOpcionaisVazios(valor: unknown): unknown {
  if (typeof valor !== 'object' || valor === null) return valor;
  const { inscricaoEstadual, endereco, ...resto } = valor as Record<string, unknown>;
  const vazio = (texto: unknown) => typeof texto === 'string' && texto.trim() === '';
  let enderecoLimpo = endereco;
  if (typeof endereco === 'object' && endereco !== null) {
    const { complemento, ...outros } = endereco as Record<string, unknown>;
    enderecoLimpo = vazio(complemento) ? outros : endereco;
  }
  return {
    ...resto,
    endereco: enderecoLimpo,
    ...(inscricaoEstadual === undefined || vazio(inscricaoEstadual) ? {} : { inscricaoEstadual }),
  };
}

const remetenteFormulario = z.preprocess(semOpcionaisVazios, remetenteFreteSchema);

/**
 * Formulário "Dados de envio": o contrato mais a caixa da contingência. Desmarcada, a contingência
 * não é validada e vai como `null`. Sai no formato do PUT.
 */
export const formularioDadosEnvioSchema = z
  .discriminatedUnion('usarContingencia', [
    z.object({
      remetente: remetenteFormulario,
      usarContingencia: z.literal(true),
      contingencia: contingenciaFreteSchema,
      postagemDias: postagemDiasSchema,
    }),
    z.object({
      remetente: remetenteFormulario,
      usarContingencia: z.literal(false),
      contingencia: z.unknown(),
      postagemDias: postagemDiasSchema,
    }),
  ])
  .transform((valores): FreteLoja => ({
    remetente: valores.remetente,
    contingencia: valores.usarContingencia ? valores.contingencia : null,
    postagemDias: valores.postagemDias,
  }));

/** Valores do formulário enquanto a pessoa digita. */
export interface EntradaDadosEnvio {
  remetente: {
    nome: string;
    documento: string;
    telefone: string;
    email: string;
    inscricaoEstadual: string;
    endereco: {
      cep: string;
      logradouro: string;
      numero: string;
      complemento: string;
      bairro: string;
      cidade: string;
      uf: string;
    };
  };
  usarContingencia: boolean;
  /** Centavos; `null` é vazio. */
  contingencia: { valorCentavos: number | null; prazoDias: number | null };
  /** Dias para postar (fatia 8c); `NaN` é vazio. */
  postagemDias: number;
}

/** Valores iniciais a partir do que está salvo (vazio se a loja ainda não preencheu). */
export function valoresDoFormulario(salvos: FreteLojaResposta): EntradaDadosEnvio {
  const r = salvos.remetente;
  return {
    remetente: {
      nome: r?.nome ?? '',
      documento: r?.documento ?? '',
      telefone: r?.telefone ?? '',
      email: r?.email ?? '',
      inscricaoEstadual: r?.inscricaoEstadual ?? '',
      endereco: {
        cep: r?.endereco.cep ?? '',
        logradouro: r?.endereco.logradouro ?? '',
        numero: r?.endereco.numero ?? '',
        complemento: r?.endereco.complemento ?? '',
        bairro: r?.endereco.bairro ?? '',
        cidade: r?.endereco.cidade ?? '',
        uf: r?.endereco.uf ?? '',
      },
    },
    usarContingencia: salvos.contingencia !== null,
    contingencia: {
      valorCentavos: salvos.contingencia?.valorCentavos ?? null,
      prazoDias: salvos.contingencia?.prazoDias ?? null,
    },
    postagemDias: salvos.postagemDias,
  };
}

// ------------------------------------------------------------------- retorno da autorização

/** O que voltou na URL de retorno do Melhor Envio. */
export type RetornoAutorizacao =
  | { tipo: 'autorizacao'; dados: ConcluirAutorizacaoFrete }
  /** O lojista recusou no Melhor Envio (o valor de `error` nunca é exibido). */
  | { tipo: 'recusada' }
  /** Sem código ou sem state: link incompleto, ou a página foi recarregada. */
  | { tipo: 'incompleta' };

export function lerRetornoAutorizacao(busca: string): RetornoAutorizacao {
  const parametros = new URLSearchParams(busca);
  if (parametros.has('error')) return { tipo: 'recusada' };
  const dados = concluirAutorizacaoFreteSchema.safeParse({
    code: parametros.get('code') ?? undefined,
    state: parametros.get('state') ?? undefined,
  });
  return dados.success ? { tipo: 'autorizacao', dados: dados.data } : { tipo: 'incompleta' };
}
