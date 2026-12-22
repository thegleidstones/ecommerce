import { describe, expect, it } from 'vitest';
import { assinarAviso } from '../../../../test/apoio/resend-falso.js';
import { assinaturaSvixValida, TOLERANCIA_SVIX_S } from '../assinatura-svix.js';

// Vetor publicado na documentação do Svix e do Resend.
const SEGREDO = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const CORPO = Buffer.from('{"test": 2432232314}');
const VETOR = {
  id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp: '1614265330',
  assinatura: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
};
const NA_HORA = Number(VETOR.timestamp) * 1000;

const valida = (mudancas: Partial<Record<keyof typeof VETOR, unknown>> = {}, agora = NA_HORA) =>
  assinaturaSvixValida({ ...VETOR, ...mudancas }, CORPO, SEGREDO, agora);

describe('assinaturaSvixValida', () => {
  it('confere com o vetor do Svix', () => {
    expect(valida()).toBe(true);
  });

  it('recusa corpo, id ou hora alterados e outro segredo', () => {
    const outroCorpo = Buffer.from('{"test": 2432232315}');
    expect(assinaturaSvixValida(VETOR, outroCorpo, SEGREDO, NA_HORA)).toBe(false);
    expect(valida({ id: 'msg_outro' })).toBe(false);
    expect(valida({ timestamp: '1614265331' })).toBe(false);
    const outro = `whsec_${Buffer.alloc(24, 'x').toString('base64')}`;
    expect(assinaturaSvixValida(VETOR, CORPO, outro, NA_HORA)).toBe(false);
  });

  it('aceita até 5 min de diferença no relógio, para os dois lados', () => {
    const limite = TOLERANCIA_SVIX_S * 1000;
    expect(valida({}, NA_HORA + limite)).toBe(true);
    expect(valida({}, NA_HORA - limite)).toBe(true);
    expect(valida({}, NA_HORA + limite + 1000)).toBe(false);
    expect(valida({}, NA_HORA - limite - 1000)).toBe(false);
  });

  it('com várias assinaturas, basta uma v1 conferir', () => {
    const errada = `v1,${Buffer.alloc(32).toString('base64')}`;
    expect(valida({ assinatura: `${errada} ${VETOR.assinatura}` })).toBe(true);
    expect(valida({ assinatura: errada })).toBe(false);
    expect(valida({ assinatura: VETOR.assinatura.replace('v1,', 'v1a,') })).toBe(false);
  });

  it('recusa cabeçalho ausente, repetido ou malformado', () => {
    for (const campo of ['id', 'timestamp', 'assinatura'] as const) {
      for (const valor of [undefined, '', [VETOR[campo]]]) {
        expect(valida({ [campo]: valor }), `${campo} ${String(valor)}`).toBe(false);
      }
    }
    for (const timestamp of ['agora', '-1', '1614265330.5', '1e9']) {
      expect(valida({ timestamp })).toBe(false);
    }
    for (const assinatura of ['v1', 'v1,', 'v1,x', VETOR.assinatura.slice(3)]) {
      expect(valida({ assinatura })).toBe(false);
    }
  });

  it('o servidor falso assina no mesmo formato', () => {
    const cabecalhos = assinarAviso(CORPO.toString(), {
      id: VETOR.id,
      timestamp: Number(VETOR.timestamp),
      segredo: SEGREDO,
    });
    expect(cabecalhos['svix-signature']).toBe(VETOR.assinatura);
  });
});
