import { type ArgumentMetadata, Injectable, ParseUUIDPipe } from '@nestjs/common';

/**
 * Id do caminho sempre em minúsculas, como o banco devolve. O ParseUUIDPipe aceita maiúsculas e as
 * mantém: comparar o texto com outro id, ou usá-lo numa chave do Redis, falharia em silêncio.
 */
@Injectable()
export class IdDoCaminho extends ParseUUIDPipe {
  override async transform(valor: string, metadados: ArgumentMetadata): Promise<string> {
    // Sem a opção `optional`, o pipe nunca devolve vazio.
    return (await super.transform(valor, metadados))!.toLowerCase();
  }
}
