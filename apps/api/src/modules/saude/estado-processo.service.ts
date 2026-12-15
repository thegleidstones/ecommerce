import { Injectable } from '@nestjs/common';

/** Estado do processo: ao receber SIGTERM, deixa de estar "pronto" antes de fechar o servidor. */
@Injectable()
export class EstadoProcesso {
  private _encerrando = false;

  get encerrando(): boolean {
    return this._encerrando;
  }

  marcarEncerrando(): void {
    this._encerrando = true;
  }
}
