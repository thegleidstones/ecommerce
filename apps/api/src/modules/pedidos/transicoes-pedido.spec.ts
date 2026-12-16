import { STATUS_PEDIDO } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { efeitoNasReservas, transicaoPermitida } from './transicoes-pedido.js';

describe('transições do pedido', () => {
  it('aguardando pagamento vai para pago, expirado ou cancelado', () => {
    expect(transicaoPermitida('aguardando_pagamento', 'pago')).toBe(true);
    expect(transicaoPermitida('aguardando_pagamento', 'expirado')).toBe(true);
    expect(transicaoPermitida('aguardando_pagamento', 'cancelado')).toBe(true);
    expect(transicaoPermitida('aguardando_pagamento', 'aguardando_pagamento')).toBe(false);
  });

  it('status finais não saem do lugar', () => {
    for (const de of ['pago', 'expirado', 'cancelado'] as const) {
      for (const para of STATUS_PEDIDO) expect(transicaoPermitida(de, para)).toBe(false);
    }
  });

  it('pago baixa as reservas; expirado e cancelado liberam', () => {
    expect(efeitoNasReservas('pago')).toBe('baixar');
    expect(efeitoNasReservas('expirado')).toBe('liberar');
    expect(efeitoNasReservas('cancelado')).toBe('liberar');
    expect(efeitoNasReservas('aguardando_pagamento')).toBeNull();
  });
});
