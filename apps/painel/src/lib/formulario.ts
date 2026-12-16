import type { UseFormRegisterReturn } from 'react-hook-form';

/**
 * Registro de campo independente do tipo do formulário: permite que criar e editar (schemas
 * diferentes do contrato, com os mesmos nomes de campo) compartilhem o mesmo componente.
 */
export type Registrar<N extends string> = (
  nome: N,
  opcoes?: { setValueAs?: (valor: unknown) => unknown },
) => UseFormRegisterReturn;

export type ErrosDe<N extends string> = Partial<Record<N, { message?: string } | undefined>>;
