import { describe, expect, it } from 'vitest';
import { statusDoAsaas } from '../status-asaas.js';
import { centavosParaReais, dataVencimento, reaisParaCentavos } from '../valores.js';

describe('valores do Asaas', () => {
  it('centavos ↔ reais, com arredondamento do ponto flutuante', () => {
    expect(centavosParaReais(12990)).toBe(129.9);
    expect(reaisParaCentavos(129.9)).toBe(12990);
    expect(reaisParaCentavos(0.1 + 0.2)).toBe(30);
    expect(reaisParaCentavos(1.005)).toBe(100); // 100,49999… em ponto flutuante
    expect(reaisParaCentavos(70)).toBe(7000);
    for (const centavos of [1, 99, 100, 7000, 12990, 99999999]) {
      expect(reaisParaCentavos(centavosParaReais(centavos))).toBe(centavos);
    }
  });

  it('recusa valores não finitos, negativos ou fracionários', () => {
    for (const ruim of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => centavosParaReais(ruim), String(ruim)).toThrow(RangeError);
    }
    for (const ruim of [-0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => reaisParaCentavos(ruim), String(ruim)).toThrow(RangeError);
    }
  });

  it('dueDate é a data no fuso de São Paulo, também perto da meia-noite UTC', () => {
    expect(dataVencimento(new Date('2026-12-17T15:00:00Z'))).toBe('2026-12-17');
    // 01:30 UTC = 22:30 do dia anterior em São Paulo (UTC−3).
    expect(dataVencimento(new Date('2026-12-18T01:30:00Z'))).toBe('2026-12-17');
    expect(dataVencimento(new Date('2026-12-18T03:00:00Z'))).toBe('2026-12-18');
    expect(() => dataVencimento(new Date('x'))).toThrow(RangeError);
  });
});

describe('status do Asaas', () => {
  it.each([
    ['RECEIVED', 'pago'],
    ['CONFIRMED', 'pago'],
    ['RECEIVED_IN_CASH', 'pago'],
    ['REFUNDED', 'estornado'],
    ['CHARGEBACK_REQUESTED', 'estornado'],
    ['CHARGEBACK_DISPUTE', 'estornado'],
    ['AWAITING_CHARGEBACK_REVERSAL', 'pendente'],
    ['PENDING', 'pendente'],
    ['OVERDUE', 'pendente'],
    ['AWAITING_RISK_ANALYSIS', 'pendente'],
    ['REFUND_REQUESTED', 'pendente'],
    ['REFUND_IN_PROGRESS', 'pendente'],
    ['STATUS_NOVO', 'pendente'],
  ] as const)('%s → %s', (status, esperado) => {
    expect(statusDoAsaas(status)).toBe(esperado);
  });

  it('apagada é cancelada, mesmo paga', () => {
    expect(statusDoAsaas('RECEIVED', true)).toBe('cancelado');
    expect(statusDoAsaas('PENDING', true)).toBe('cancelado');
  });
});
