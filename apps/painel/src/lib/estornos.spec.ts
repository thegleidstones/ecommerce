import type { PagamentoPainel } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import {
  estornarPagamento,
  estornoTerminou,
  mensagemConflitoEstorno,
  mensagemErroEstorno,
  situacaoDevolucao,
  valorADevolver,
} from './estornos';

const SOLICITADO_EM = '2026-12-18T12:00:00.000Z';

const PAGAMENTO: PagamentoPainel = {
  id: '00000000-0000-4000-8000-000000000001',
  status: 'aprovado',
  metodo: 'pix',
  valorCentavos: 7000,
  expiraEm: null,
  atualizadoEm: SOLICITADO_EM,
  divergencia: 'pedido_encerrado',
  valorRecebidoCentavos: 7000,
  estorno: null,
  estornavel: true,
  estornadoForaEm: null,
  contestacao: null,
  contestacaoEm: null,
};

const comEstorno = (
  estado: 'solicitado' | 'concluido' | 'falhou',
  erroCodigo: string | null = null,
): PagamentoPainel => ({
  ...PAGAMENTO,
  estorno: { estado, solicitadoEm: SOLICITADO_EM, erroCodigo },
});

describe('estornarPagamento', () => {
  it('POST na rota do pagamento do pedido, sem corpo, e valida a resposta', async () => {
    const chamadas: { metodo: string | undefined; caminho: string; corpo: unknown }[] = [];
    const resposta = comEstorno('solicitado');
    const buscar = vi.fn<typeof fetch>((url, init) => {
      chamadas.push({
        metodo: init?.method,
        caminho: new URL(url instanceof Request ? url.url : url.toString()).pathname,
        corpo: init?.body,
      });
      return Promise.resolve(new Response(JSON.stringify(resposta), { status: 202 }));
    });
    const api = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
    expect(await estornarPagamento(api, 'p1', PAGAMENTO.id)).toEqual(resposta);
    expect(chamadas).toEqual([
      {
        metodo: 'POST',
        caminho: `/painel/pedidos/p1/pagamentos/${PAGAMENTO.id}/estornar`,
        corpo: undefined,
      },
    ]);
  });
});

describe('situacaoDevolucao', () => {
  it('null sem divergência', () => {
    expect(situacaoDevolucao({ divergencia: null, estorno: null })).toBeNull();
  });

  it('segue o estado do estorno', () => {
    expect(situacaoDevolucao(PAGAMENTO)).toBe('a_devolver');
    expect(situacaoDevolucao(comEstorno('solicitado'))).toBe('devolvendo');
    expect(situacaoDevolucao(comEstorno('concluido'))).toBe('devolvido');
    expect(situacaoDevolucao(comEstorno('falhou', 'estorno_recusado'))).toBe('falhou');
  });
});

describe('valorADevolver', () => {
  it('usa o recebido; sem ele, o cobrado', () => {
    expect(valorADevolver({ valorCentavos: 7000, valorRecebidoCentavos: 6500 })).toBe(6500);
    expect(valorADevolver({ valorCentavos: 7000, valorRecebidoCentavos: null })).toBe(7000);
  });
});

describe('mensagens', () => {
  it('códigos conhecidos têm texto próprio; os outros mostram o código', () => {
    expect(mensagemErroEstorno('estorno_recusado')).toMatch(/recusou/);
    expect(mensagemErroEstorno('provedor_indisponivel')).toMatch(/Integrações/);
    expect(mensagemErroEstorno('estorno_nao_confirmado')).toMatch(/não confirmou/);
    expect(mensagemErroEstorno('erro_desconhecido')).toBe(
      'Falha ao devolver (código erro_desconhecido).',
    );
    expect(mensagemErroEstorno(null)).toBe('Falha ao devolver.');
  });

  it('não cai em propriedades herdadas do objeto', () => {
    expect(mensagemErroEstorno('toString')).toBe('Falha ao devolver (código toString).');
  });

  it('conflito: os dois motivos e o corpo inesperado', () => {
    expect(mensagemConflitoEstorno({ mensagem: 'x', motivo: 'nao_estornavel' })).toMatch(
      /não pode mais/,
    );
    expect(mensagemConflitoEstorno({ mensagem: 'x', motivo: 'estorno_em_andamento' })).toMatch(
      /em andamento/,
    );
    expect(mensagemConflitoEstorno({ motivo: 'outro' })).toBe(
      'O pagamento mudou. Confira a situação atual.',
    );
  });
});

describe('estornoTerminou', () => {
  it('termina quando sai de solicitado', () => {
    expect(estornoTerminou(comEstorno('solicitado'), comEstorno('concluido'))).toBe(true);
    expect(estornoTerminou(comEstorno('solicitado'), comEstorno('falhou', 'x'))).toBe(true);
  });

  it('não termina enquanto segue solicitado, sem o pagamento ou se não estava solicitado', () => {
    expect(estornoTerminou(comEstorno('solicitado'), comEstorno('solicitado'))).toBe(false);
    expect(estornoTerminou(comEstorno('solicitado'), undefined)).toBe(false);
    expect(estornoTerminou(PAGAMENTO, comEstorno('concluido'))).toBe(false);
  });
});
