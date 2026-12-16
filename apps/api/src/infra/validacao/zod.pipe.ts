import { BadRequestException, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';

/**
 * Valida a entrada com o schema de packages/contratos (o mesmo dos formulários).
 * O erro devolve só caminho e mensagem de cada problema, nunca o valor recebido.
 */
export class ValidacaoZod<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(valor: unknown): z.output<S> {
    const resultado = this.schema.safeParse(valor);
    if (!resultado.success) {
      throw new BadRequestException({
        mensagem: 'Dados inválidos.',
        problemas: resultado.error.issues.map((problema) => ({
          campo: problema.path.join('.'),
          mensagem: problema.message,
        })),
      });
    }
    return resultado.data;
  }
}
