'use client';

import { Campo } from '@ecommerce/ui/painel';
import { type ComponentProps, useRef, useState } from 'react';
import { DICA_CODIGO, FORMULARIO_CODIGO, problemaDoCodigo } from '../lib/entrada';
import '../lib/validacao';
import { Confirmacao } from './confirmacao';

/**
 * Confirmação que pede o código do aplicativo de quem age. `aoConfirmar` lança o erro do código
 * recusado, que aparece no campo; os outros erros são de quem chama.
 */
export function ConfirmacaoComCodigo({
  id,
  children,
  aoConfirmar,
  ...props
}: Omit<ComponentProps<typeof Confirmacao>, 'aoConfirmar' | 'aoVoltar'> & {
  /** Id do campo: pode haver mais de uma confirmação aberta na tela. */
  id: string;
  /** Devolve false para continuar na confirmação (ex.: falta preencher outro campo). */
  aoConfirmar: (codigo: string) => Promise<boolean>;
}) {
  const [codigo, setCodigo] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const campo = useRef<HTMLInputElement>(null);

  function limpar() {
    setCodigo('');
    setErro(null);
  }

  function recusar(mensagem: string): false {
    setErro(mensagem);
    campo.current?.focus();
    campo.current?.select();
    return false;
  }

  async function confirmar(): Promise<boolean> {
    const lido = FORMULARIO_CODIGO.aplicativo.safeParse({ codigo });
    if (!lido.success) return recusar(lido.error.issues[0]!.message);
    setErro(null);
    try {
      const concluida = await aoConfirmar(lido.data.codigo);
      if (concluida) limpar();
      return concluida;
    } catch (falha) {
      const problema = problemaDoCodigo(falha);
      if (!problema) throw falha;
      return recusar(problema);
    }
  }

  return (
    <Confirmacao {...props} aoConfirmar={confirmar} aoVoltar={limpar}>
      {children}
      <Campo id={id} rotulo="Código do seu aplicativo" dica={DICA_CODIGO} erro={erro ?? undefined}>
        {(atributos) => (
          <input
            {...atributos}
            ref={campo}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={codigo}
            onChange={(evento) => setCodigo(evento.target.value)}
          />
        )}
      </Campo>
    </Confirmacao>
  );
}
