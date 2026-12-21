import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MuitasTentativasException,
  type LimitesService,
} from '../../../infra/auth/limites.service.js';
import type { BancoLoja } from '../../../infra/banco/banco-loja.service.js';
import type { ContextoRequisicao } from '../../../infra/contexto/contexto.js';
import { CotacaoFreteService, FreteIndisponivelError } from '../cotacao-frete.service.js';
import type { DadosEnvioCotacao } from '../dados-envio.service.js';
import {
  ErroProvedorFrete,
  type ItemCotacao,
  type OpcaoCotada,
  type ProvedorFrete,
} from '../provedor-frete.js';
import type { ResolvedorProvedorFrete } from '../resolvedor-provedor-frete.js';

const LOJA = '11111111-1111-4111-8111-111111111111';
let envio: DadosEnvioCotacao;

vi.mock('../dados-envio.service.js', () => ({
  dadosEnvioParaCotacao: () => Promise.resolve(envio),
}));

const ITEM: ItemCotacao = {
  variacaoId: 'v1',
  quantidade: 1,
  pesoG: 100,
  alturaMm: 10,
  larguraMm: 10,
  comprimentoMm: 10,
  precoUnitarioCentavos: 1000,
};

const opcao = (id: string, valorCentavos: number, prazoDias: number): OpcaoCotada => ({
  id,
  nome: id,
  transportadora: 'T',
  prazoDias,
  valorCentavos,
  volumes: [],
});

function montar(cotar: ProvedorFrete['cotar'], ativo = true, tetoEstourado = false) {
  const guardado = new Map<string, string>();
  const redis = {
    get: (k: string) => Promise.resolve(guardado.get(k) ?? null),
    set: (k: string, v: string, ...opcoes: string[]) => {
      if (opcoes.includes('NX') && guardado.has(k)) return Promise.resolve(null);
      guardado.set(k, v);
      return Promise.resolve('OK');
    },
    exists: (k: string) => Promise.resolve(guardado.has(k) ? 1 : 0),
  } as unknown as Redis;
  const limites = {
    daLoja: () => ({
      porValor: () =>
        tetoEstourado ? Promise.reject(new MuitasTentativasException()) : Promise.resolve(),
    }),
  } as unknown as LimitesService;
  const adaptador = { nome: 'melhor_envio', testarConexao: vi.fn(), cotar: vi.fn(cotar) };
  const servico = new CotacaoFreteService(
    redis,
    { transacao: (fn: (tx: unknown) => unknown) => fn({}) } as unknown as BancoLoja,
    { tenantIdObrigatorio: () => LOJA } as unknown as ContextoRequisicao,
    {
      daLoja: () => Promise.resolve(ativo ? { adaptador, integracaoId: 'i1' } : null),
    } as unknown as ResolvedorProvedorFrete,
    limites,
  );
  return {
    adaptador,
    guardado,
    cotar: (itens = [ITEM]) => servico.cotar('20040002', () => Promise.resolve(itens)),
  };
}

beforeEach(() => {
  envio = {
    origemCep: '01310100',
    contingencia: { valorCentavos: 900, prazoDias: 9 },
    postagemDias: 3,
  };
});

describe('CotacaoFreteService: recusa e teto', () => {
  it('recusa definitiva do provedor (4xx): lista vazia, sem contingência, cache nem disjuntor', async () => {
    const { cotar, guardado } = montar(() =>
      Promise.reject(new ErroProvedorFrete('requisicao_recusada', 'recusada', false)),
    );
    expect((await cotar())!.opcoes).toEqual([]);
    expect(guardado.size).toBe(0);
  });

  it('teto da loja estourado: contingência sem chamar o provedor nem abrir o disjuntor', async () => {
    const { cotar, adaptador, guardado } = montar(() => Promise.resolve([]), true, true);
    expect((await cotar())!.opcoes).toEqual([expect.objectContaining({ id: 'contingencia' })]);
    expect(adaptador.cotar).not.toHaveBeenCalled();
    expect(guardado.size).toBe(0);
  });
});

describe('CotacaoFreteService', () => {
  it('ordena por valor e prazo e soma os dias para postar', async () => {
    const { cotar } = montar(() =>
      Promise.resolve([opcao('c', 2000, 1), opcao('a', 1000, 5), opcao('b', 1000, 2)]),
    );
    const { opcoes } = (await cotar())!;
    expect(opcoes.map((o) => [o.id, o.prazoDias])).toEqual([
      ['b', 5],
      ['a', 8],
      ['c', 4],
    ]);
    expect(opcoes.every((o) => !o.contingencia)).toBe(true);
  });

  it('sem frete ativo: null; sem itens: lista vazia, sem chamar o provedor', async () => {
    expect(await montar(() => Promise.resolve([]), false).cotar()).toBeNull();
    const { cotar, adaptador } = montar(() => Promise.resolve([opcao('a', 1, 1)]));
    expect((await cotar([]))!.opcoes).toEqual([]);
    expect(adaptador.cotar).not.toHaveBeenCalled();
  });

  it('guarda o sucesso (lista vazia inclusive) com a chave da loja', async () => {
    const { cotar, adaptador, guardado } = montar(() => Promise.resolve([]));
    await cotar();
    await cotar();
    expect(adaptador.cotar).toHaveBeenCalledTimes(1);
    expect([...guardado.keys()]).toEqual([expect.stringMatching(`^tenant:${LOJA}:frete-cotacao:`)]);
  });

  it('falha: contingência com a postagem, nunca no cache; disjuntor só em falha que pode passar', async () => {
    const queda = montar(() =>
      Promise.reject(new ErroProvedorFrete('provedor_indisponivel', 'fora', true)),
    );
    expect((await queda.cotar())!.opcoes).toEqual([
      expect.objectContaining({
        id: 'contingencia',
        prazoDias: 12,
        valorCentavos: 900,
        contingencia: true,
      }),
    ]);
    expect([...queda.guardado.keys()]).toEqual([`tenant:${LOJA}:frete-disjuntor`]);

    const daLoja = montar(() =>
      Promise.reject(new ErroProvedorFrete('medidas_incompletas', 'loja', false)),
    );
    await daLoja.cotar();
    expect(daLoja.guardado.size).toBe(0);
    // Variação sem medida: um aviso por janela, marcado no Redis da loja.
    await daLoja.cotar([{ ...ITEM, pesoG: null }]);
    expect([...daLoja.guardado.keys()]).toEqual([`tenant:${LOJA}:frete-aviso-medidas`]);

    envio = { ...envio, contingencia: null };
    await expect(daLoja.cotar()).rejects.toBeInstanceOf(FreteIndisponivelError);
  });
});
