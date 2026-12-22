import { describe, expect, it } from 'vitest';
import { erroSaneado } from '../../../infra/eventos/despachante-eventos.js';
import { motivoDoEvento } from '../motivo-evento.js';

const saneado = (nome: string, extra: object = {}) =>
  erroSaneado(Object.assign(new Error('maria@exemplo.com 529.982.247-25'), { name: nome }, extra))
    .message;

describe('motivoDoEvento', () => {
  it.each([
    ['provedor_pagamento:sem_integracao', 'provedor_pagamento:sem_integracao'],
    ['webhook_falso:assinatura_recusada', 'webhook_falso:assinatura_recusada'],
    ['evento inválido', 'evento_invalido'],
    [saneado('ErroProvedorFrete'), 'erro:ErroProvedorFrete'],
    [saneado('Error', { code: 'ECONNREFUSED' }), 'erro:Error:ECONNREFUSED'],
    [
      saneado('DrizzleQueryError', { cause: { code: '23505', constraint: 'pedidos_numero_key' } }),
      'erro:DrizzleQueryError:23505:pedidos_numero_key',
    ],
  ])('%s vira %s', (falha, motivo) => {
    expect(motivoDoEvento(falha)).toBe(motivo);
  });

  it.each([
    [undefined],
    [null],
    [''],
    ['duplicate key: maria@exemplo.com'],
    ['CPF 529.982.247-25 inválido'],
    ['52998224725'],
    ['provedor_pagamento:maria@exemplo.com'],
    ['provedor_pagamento:52998224725'],
    ['provedor_pagamento:recusado pelo cliente Maria'],
    ['evento inválido: maria@exemplo.com'],
    ['tipo=Error codigo=52998224725'],
    ['tipo=Error maria@exemplo.com'],
    ['tipo=Error restricao=maria@exemplo.com'],
    ['tipo=Error\nmaria@exemplo.com'],
  ])('texto livre (%j) vira desconhecido', (falha) => {
    expect(motivoDoEvento(falha)).toBe('desconhecido');
  });
});
