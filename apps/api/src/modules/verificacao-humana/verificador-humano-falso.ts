import { Injectable } from '@nestjs/common';
import type { VerificadorHumano } from './verificador-humano.js';

/** Lugar reservado do Turnstile: aprova sempre. A produção o recusa (ver configuracao.ts). */
@Injectable()
export class VerificadorHumanoFalso implements VerificadorHumano {
  verificar(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
