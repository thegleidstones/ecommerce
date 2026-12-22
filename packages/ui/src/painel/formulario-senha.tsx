'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { mensagemDeErro } from './api.js';
import { Aviso } from './aviso.js';
import { Botao } from './botao.js';
import { Campo } from './campo.js';
import { criarSenhaNovaSchema, type SenhaNova } from './senha.js';
import { aplicarProblemasDaApi } from './validacao.js';

/**
 * Senha nova com confirmação. `aoEnviar` trata os erros que mudam a tela (link vencido); os que
 * ele lançar aparecem aqui, e o que foi digitado fica. `pedirAtual`: troca de quem já entrou.
 */
export function FormularioSenha({
  pedirAtual = false,
  rotuloBotao,
  aoEnviar,
}: {
  pedirAtual?: boolean;
  rotuloBotao: string;
  aoEnviar: (senha: string, senhaAtual: string) => Promise<void>;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<SenhaNova>({
    resolver: zodResolver(criarSenhaNovaSchema(pedirAtual)),
    defaultValues: { senhaAtual: '', senha: '', confirmacao: '' },
  });
  const { errors, isSubmitting } = formulario.formState;

  async function enviar({ senha, senhaAtual }: SenhaNova) {
    setErro(null);
    try {
      await aoEnviar(senha, senhaAtual);
    } catch (falha) {
      // Na troca logado, o contrato chama a senha nova de `senhaNova`.
      const aplicou = aplicarProblemasDaApi<SenhaNova & { senhaNova: string }>(
        falha,
        (campo, problema) => formulario.setError(campo === 'senhaNova' ? 'senha' : campo, problema),
      );
      if (!aplicou) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      className="pilha"
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(enviar)(evento)}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {pedirAtual ? (
        <Campo id="senhaAtual" rotulo="Senha atual" erro={errors.senhaAtual?.message}>
          {(atributos) => (
            <input
              {...atributos}
              type="password"
              autoComplete="current-password"
              {...formulario.register('senhaAtual')}
            />
          )}
        </Campo>
      ) : null}
      <Campo
        id="senha"
        rotulo="Nova senha"
        dica="Pelo menos 12 caracteres. Uma frase curta funciona bem."
        erro={errors.senha?.message}
      >
        {(atributos) => (
          <input
            {...atributos}
            type="password"
            autoComplete="new-password"
            {...formulario.register('senha')}
          />
        )}
      </Campo>
      <Campo id="confirmacao" rotulo="Repita a senha" erro={errors.confirmacao?.message}>
        {(atributos) => (
          <input
            {...atributos}
            type="password"
            autoComplete="new-password"
            {...formulario.register('confirmacao')}
          />
        )}
      </Campo>
      <Botao type="submit" variante="primario" ocupado={isSubmitting}>
        {isSubmitting ? 'Salvando…' : rotuloBotao}
      </Botao>
    </form>
  );
}
