'use client';

import { type InputHTMLAttributes, useState } from 'react';
import { centavosParaTexto, textoParaCentavos } from '../lib/formatos';

type PropsEntradaDinheiro = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'type' | 'inputMode'
> & {
  /** Centavos (como no contrato); `null` é vazio; `NaN` é texto inválido. */
  valor: number | null | undefined;
  aoMudar: (centavos: number | null) => void;
};

function mesmo(a: number | null | undefined, b: number | null | undefined): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

/** Campo de dinheiro: o lojista digita "129,90" e o formulário guarda 12990 (centavos). */
export function EntradaDinheiro({ valor, aoMudar, ...resto }: PropsEntradaDinheiro) {
  const [texto, setTexto] = useState(() => centavosParaTexto(valor));
  const [anterior, setAnterior] = useState(valor);
  // Valor trocado de fora (recarga do formulário): atualiza o texto exibido.
  if (!mesmo(valor, anterior)) {
    setAnterior(valor);
    setTexto(centavosParaTexto(valor));
  }
  return (
    <input
      {...resto}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      placeholder={resto.placeholder ?? '0,00'}
      value={texto}
      onChange={(evento) => {
        const novo = evento.target.value;
        const centavos = textoParaCentavos(novo);
        setTexto(novo);
        setAnterior(centavos);
        aoMudar(centavos);
      }}
    />
  );
}
