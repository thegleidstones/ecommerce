import { Injectable, Logger } from '@nestjs/common';
import type { MensagemEmail, ProvedorEmail } from './provedor-email.js';

/** Mensagens guardadas: as mais antigas saem. */
const TETO_MENSAGENS = 100;

/** Não envia nada: guarda as últimas mensagens em memória. A produção o recusa (configuracao.ts). */
@Injectable()
export class ProvedorEmailFalso implements ProvedorEmail {
  readonly nome = 'falso';
  /** Por chave de idempotência, como o provedor real: repetir não duplica. */
  readonly enviadas = new Map<string, MensagemEmail>();
  private readonly logger = new Logger(ProvedorEmailFalso.name);

  enviar(mensagem: MensagemEmail): Promise<{ idExterno: string }> {
    if (!this.enviadas.has(mensagem.chaveIdempotencia)) {
      this.enviadas.set(mensagem.chaveIdempotencia, mensagem);
      if (this.enviadas.size > TETO_MENSAGENS) {
        this.enviadas.delete(this.enviadas.keys().next().value!);
      }
      this.logger.log({ tipo: mensagem.tipo }, 'e-mail falso: nada foi enviado');
    }
    return Promise.resolve({ idExterno: `falso_${mensagem.chaveIdempotencia}` });
  }
}
