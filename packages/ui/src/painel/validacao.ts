import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { z } from 'zod';
import { ErroApi } from './api.js';

/**
 * Mensagens do Zod em português para os formulários (os schemas são os mesmos do contrato).
 * Cada painel chama uma vez, em `lib/validacao.ts`: chamada explícita, para o empacotador não a descartar.
 * A instância do Zod é única no monorepo (mesma versão), então vale também para os schemas
 * importados de @ecommerce/contratos.
 */
export function configurarMensagensZod(): void {
  z.config({
    ...z.locales.ptBR(),
    customError: (problema) => {
      if (problema.code !== 'invalid_type') return undefined;
      if (problema.input === null || problema.input === undefined) return 'Campo obrigatório.';
      if (typeof problema.input === 'number' && Number.isNaN(problema.input)) {
        return 'Valor inválido.';
      }
      if (problema.expected === 'int' && typeof problema.input === 'number') {
        return 'Use um número inteiro.';
      }
      return undefined;
    },
  });
}

/**
 * Leva os problemas do 400 da API (`{ campo, mensagem }`) para os campos do formulário.
 * Devolve `true` se algum foi aplicado.
 */
export function aplicarProblemasDaApi<T extends FieldValues>(
  erro: unknown,
  definirErro: UseFormSetError<T>,
): boolean {
  if (!(erro instanceof ErroApi) || erro.problemas.length === 0) return false;
  for (const problema of erro.problemas) {
    if (problema.campo) {
      definirErro(problema.campo as Path<T>, { type: 'api', message: problema.mensagem });
    }
  }
  return true;
}
