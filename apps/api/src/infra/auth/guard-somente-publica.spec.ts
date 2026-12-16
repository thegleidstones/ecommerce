import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { GuardSomentePublica } from './guard-somente-publica.js';
import { METADADO_PUBLICA } from './metadados.js';

class Controle {}
const aberta = () => undefined;
const fechada = () => undefined;
Reflect.defineMetadata(METADADO_PUBLICA, true, aberta);

function execucao(handler: () => void): ExecutionContext {
  return { getHandler: () => handler, getClass: () => Controle } as unknown as ExecutionContext;
}

describe('guard do worker', () => {
  const guard = new GuardSomentePublica(new Reflector());

  it('libera rota @Publica', () => {
    expect(guard.canActivate(execucao(aberta))).toBe(true);
  });

  it('nega qualquer outra rota', () => {
    expect(() => guard.canActivate(execucao(fechada))).toThrow(ForbiddenException);
  });
});
