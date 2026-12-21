import { Injectable } from '@nestjs/common';
import type { VerificadorHumano } from './verificador-humano.js';

/** Sem desafio: aprova sempre. A produção o recusa (ver configuracao.ts). */
@Injectable()
export class VerificadorHumanoFalso implements VerificadorHumano {
  readonly desafio = null;

  verificar(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
