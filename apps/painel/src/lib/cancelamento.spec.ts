import { motivoNaoCancelavelSchema } from '@ecommerce/contratos';
import { describe, expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import {
  cancelarPedido,
  mensagemConflitoCancelamento,
  secaoCancelamento,
  valorDoCancelamento,
} from './cancelamento';

describe('cancelarPedido', () => {
  it('POST na rota do pedido, sem corpo', async () => {
    const chamadas: unknown[] = [];
    const buscar = vi.fn<typeof fetch>((url, init) => {
      const caminho = new URL(url instanceof Request ? url.url : url.toString()).pathname;
      chamadas.push([init?.method, caminho, init?.body]);
      return Promise.resolve(
        new Response(JSON.stringify({ mensagem: 'x', motivo: 'ja_enviado' }), { status: 409 }),
      );
    });
    const api = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
    await expect(cancelarPedido(api, 'p1')).rejects.toMatchObject({
      status: 409,
      corpo: { motivo: 'ja_enviado' },
    });
    expect(chamadas).toEqual([['POST', '/painel/pedidos/p1/cancelar', undefined]]);
  });
});

describe('secaoCancelamento', () => {
  const com = (
    permitido: boolean,
    motivo: Parameters<typeof secaoCancelamento>[0]['cancelamento']['motivo'],
  ) => ({
    cancelamento: { permitido, motivo },
    envioEstado: null,
  });

  it('sem a permissão, nada; permitido, o botão', () => {
    expect(secaoCancelamento(com(true, null), false)).toBeNull();
    expect(secaoCancelamento(com(false, 'etiqueta_ativa'), false)).toBeNull();
    expect(secaoCancelamento(com(true, null), true)).toEqual({ tipo: 'permitido' });
  });

  it('pedido não pago ou API antiga: nada; os outros motivos são explicados', () => {
    expect(secaoCancelamento(com(false, 'nao_pago'), true)).toBeNull();
    expect(secaoCancelamento(com(false, null), true)).toBeNull();
    for (const motivo of motivoNaoCancelavelSchema.options.filter((m) => m !== 'nao_pago')) {
      const secao = secaoCancelamento(com(false, motivo), true);
      expect(secao).toMatchObject({ tipo: 'impedido', motivo });
      expect(secao).toHaveProperty(
        'texto',
        mensagemConflitoCancelamento({ mensagem: 'x', motivo }),
      );
    }
  });
});

describe('etiqueta em andamento', () => {
  it('manda esperar; com a etiqueta pronta, manda cancelar a etiqueta', () => {
    const texto = (envioEstado: 'solicitado' | 'cancelamento_solicitado' | 'gerado') =>
      secaoCancelamento(
        { cancelamento: { permitido: false, motivo: 'etiqueta_ativa' }, envioEstado },
        true,
      );
    expect(texto('solicitado')).toHaveProperty('texto', expect.stringContaining('Espere'));
    expect(texto('cancelamento_solicitado')).toEqual(texto('solicitado'));
    expect(texto('gerado')).toHaveProperty('texto', expect.stringContaining('Cancele a etiqueta'));
  });
});

describe('valorDoCancelamento', () => {
  const pagamento = { status: 'aprovado', divergencia: null, valorCentavos: 7000 } as const;

  it('o pagamento aprovado do pedido; divergentes de outras tentativas não contam', () => {
    expect(
      valorDoCancelamento([{ ...pagamento, divergencia: 'valor', valorCentavos: 1 }, pagamento]),
    ).toBe(7000);
  });

  it('dinheiro que já voltou: null', () => {
    expect(valorDoCancelamento([{ ...pagamento, status: 'estornado' }])).toBeNull();
    expect(valorDoCancelamento([])).toBeNull();
  });
});

describe('mensagemConflitoCancelamento', () => {
  it('corpo inesperado: mensagem genérica', () => {
    expect(mensagemConflitoCancelamento({ motivo: 'outro' })).toBe(
      'O pedido mudou. Confira a situação atual.',
    );
  });
});
