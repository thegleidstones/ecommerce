'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Botao, Campo } from '@ecommerce/ui/painel';
import { useForm } from 'react-hook-form';
import { FORMULARIO_CODIGO, type ModoCodigo } from '../../lib/entrada';
import '../../lib/validacao';

const TEXTOS: Record<ModoCodigo, { rotulo: string; dica: string }> = {
  aplicativo: { rotulo: 'Código do aplicativo', dica: 'Os 6 dígitos do aplicativo autenticador.' },
  recuperacao: {
    rotulo: 'Código de recuperação',
    dica: 'Um dos códigos guardados no cadastro, como k3m9p-x2c7q. Cada um vale uma vez.',
  },
};

/** Campo do código, comum ao segundo fator e à confirmação do cadastro. */
export function FormularioCodigo({
  modo,
  rotuloBotao,
  aoEnviar,
}: {
  modo: ModoCodigo;
  rotuloBotao: string;
  aoEnviar: (codigo: string) => Promise<void>;
}) {
  const { register, handleSubmit, setFocus, formState } = useForm<{ codigo: string }>({
    resolver: zodResolver(FORMULARIO_CODIGO[modo]),
    defaultValues: { codigo: '' },
  });
  const { errors, isSubmitting } = formState;

  async function enviar({ codigo }: { codigo: string }) {
    await aoEnviar(codigo);
    // Se a etapa continuou, o foco volta ao campo com o código selecionado, pronto para trocar.
    setFocus('codigo', { shouldSelect: true });
  }

  return (
    <form className="pilha" noValidate onSubmit={(evento) => void handleSubmit(enviar)(evento)}>
      <Campo
        id="codigo"
        rotulo={TEXTOS[modo].rotulo}
        dica={TEXTOS[modo].dica}
        erro={errors.codigo?.message}
      >
        {(atributos) => (
          <input
            {...atributos}
            type="text"
            inputMode={modo === 'aplicativo' ? 'numeric' : 'text'}
            autoComplete={modo === 'aplicativo' ? 'one-time-code' : 'off'}
            autoCapitalize="none"
            spellCheck={false}
            {...register('codigo')}
          />
        )}
      </Campo>
      <Botao type="submit" variante="primario" ocupado={isSubmitting}>
        {isSubmitting ? 'Conferindo…' : rotuloBotao}
      </Botao>
    </form>
  );
}
