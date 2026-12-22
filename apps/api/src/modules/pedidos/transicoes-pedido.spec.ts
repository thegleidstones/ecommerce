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

  it('expirado só volta para pago (pagamento tardio)', () => {
    for (const para of STATUS_PEDIDO) {
      expect(transicaoPermitida('expirado', para), para).toBe(para === 'pago');
    }
  });

  it('pago só vai para cancelado', () => {
    for (const para of STATUS_PEDIDO) {
      expect(transicaoPermitida('pago', para), para).toBe(para === 'cancelado');
    }
  });

  it('cancelado não sai do lugar', () => {
    for (const para of STATUS_PEDIDO) expect(transicaoPermitida('cancelado', para)).toBe(false);
  });

  it('pago baixa as reservas; a partir de expirado, reserva e baixa; expirado e cancelado liberam', () => {
    expect(efeitoNasReservas('aguardando_pagamento', 'pago')).toBe('baixar');
    expect(efeitoNasReservas('expirado', 'pago')).toBe('reservar_e_baixar');
    expect(efeitoNasReservas('aguardando_pagamento', 'expirado')).toBe('liberar');
    expect(efeitoNasReservas('aguardando_pagamento', 'cancelado')).toBe('liberar');
    expect(efeitoNasReservas('pago', 'cancelado')).toBe('devolver');
    expect(efeitoNasReservas('pago', 'aguardando_pagamento')).toBeNull();
  });
});
