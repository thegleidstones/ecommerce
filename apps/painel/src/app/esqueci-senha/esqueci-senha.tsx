'use client';

import { type PedirRedefinicaoEntrada, pedirRedefinicaoEntradaSchema } from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Aviso } from '../../componentes/aviso';
import { Botao } from '../../componentes/botao';
import { Campo } from '../../componentes/campo';
import { api, mensagemDeErro } from '../../lib/api';
import { aplicarProblemasDaApi } from '../../lib/validacao';

/** Pede o link para redefinir a senha. A mensagem é a mesma com ou sem conta. */
export function EsqueciSenha() {
  const [pedido, setPedido] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const resultado = useRef<HTMLDivElement>(null);
  const formulario = useForm<PedirRedefinicaoEntrada>({
    resolver: zodResolver(pedirRedefinicaoEntradaSchema),
    defaultValues: { email: '' },
  });
  const { errors, isSubmitting } = formulario.formState;

  // O formulário some: sem isto, o foco do teclado se perde.
  useEffect(() => {
    if (pedido) resultado.current?.focus();
  }, [pedido]);

  async function enviar(entrada: PedirRedefinicaoEntrada) {
    setErro(null);
    try {
      await api.executar('/painel/auth/esqueci-senha', {
        metodo: 'POST',
        corpo: entrada,
        semRedirecionar: true,
      });
      setPedido(true);
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  if (pedido) {
    return (
      <div ref={resultado} tabIndex={-1}>
        <Aviso tipo="sucesso" titulo="Confira o seu e-mail.">
          <p>
            Se houver uma conta com este e-mail, o link chega em alguns minutos. Se você ainda não
            criou a senha, use o convite.
          </p>
        </Aviso>
      </div>
    );
  }

  return (
    <form
      className="pilha"
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(enviar)(evento)}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <Campo
        id="email"
        rotulo="E-mail"
        dica="Enviamos um link para criar uma senha nova. Ele vale 1 hora."
        erro={errors.email?.message}
      >
        {(atributos) => (
          <input
            {...atributos}
            type="email"
            autoComplete="username"
            inputMode="email"
            {...formulario.register('email')}
          />
        )}
      </Campo>
      <Botao type="submit" variante="primario" ocupado={isSubmitting}>
        {isSubmitting ? 'Enviando…' : 'Enviar link'}
      </Botao>
    </form>
  );
}
