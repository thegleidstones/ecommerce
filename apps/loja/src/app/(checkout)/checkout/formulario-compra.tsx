'use client';

import { Botao, Campo, formatarCentavos } from '@ecommerce/ui';
import type { VerificacaoVitrine } from '@ecommerce/contratos';
import { useActionState, useState } from 'react';
import { AVISOS_CHECKOUT, type EstadoCheckout } from '../../../lib/checkout';
import { finalizarCompraAcao } from './acoes';
import { DesafioHumano } from './desafio-humano';

interface Props {
  inicial: EstadoCheckout;
  ufs: readonly string[];
  metodos: readonly { valor: string; rotulo: string }[];
  /** Desafio anti-robô exigido pela API; null: nenhum. */
  verificacao: VerificacaoVitrine | null;
}

/**
 * Formulário de compra. Progressivo (menos com o desafio anti-robô ligado, que exige JavaScript):
 * sem JavaScript, o navegador envia o formulário e o servidor
 * responde a página com o novo estado (os campos voltam preenchidos). Nada de segredo aqui. A
 * chave de idempotência é um UUID que o servidor sugere ao renderizar, mas volta pelo navegador:
 * a API não confia nela sozinha (o hash do corpo inclui o carrinho; outra chave só cria outra
 * tentativa, sujeita aos mesmos tetos).
 */
export function FormularioCompra({ inicial, ufs, metodos, verificacao }: Props) {
  const [estado, acao, pendente] = useActionState(finalizarCompraAcao, inicial);
  const [desafioPronto, setDesafioPronto] = useState(false);
  const { valores, erros } = estado;
  const aviso = estado.aviso ? AVISOS_CHECKOUT[estado.aviso] : null;

  return (
    <form action={acao} className="checkout__formulario" key={estado.versao} noValidate>
      <input type="hidden" name="chave" value={estado.chave} />
      <input type="hidden" name="totalEsperadoCentavos" value={estado.totalCentavos} />
      {aviso ? (
        <p className="checkout__alerta" role="alert">
          {aviso}
          {estado.aviso === 'total_alterado' ? (
            <>
              {' '}
              Novo total: <strong>{formatarCentavos(estado.totalCentavos)}</strong>.
            </>
          ) : null}
        </p>
      ) : null}

      <fieldset className="checkout__grupo">
        <legend>Seus dados</legend>
        <Campo
          rotulo="E-mail"
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={valores.email}
          erro={erros.email}
        />
        <Campo
          rotulo="Nome completo"
          name="nome"
          autoComplete="name"
          required
          defaultValue={valores.nome}
          erro={erros.nome}
        />
        <Campo
          rotulo="CPF"
          name="cpf"
          inputMode="numeric"
          required
          defaultValue={valores.cpf}
          erro={erros.cpf}
        />
        <Campo
          rotulo="Celular com DDD"
          name="telefone"
          type="tel"
          autoComplete="tel-national"
          required
          defaultValue={valores.telefone}
          erro={erros.telefone}
        />
      </fieldset>

      <fieldset className="checkout__grupo">
        <legend>Entrega</legend>
        <Campo
          rotulo="Rua"
          name="logradouro"
          autoComplete="address-line1"
          required
          defaultValue={valores.logradouro}
          erro={erros.logradouro}
        />
        <Campo
          rotulo="Número"
          name="numero"
          required
          defaultValue={valores.numero}
          erro={erros.numero}
        />
        <Campo
          rotulo="Complemento (opcional)"
          name="complemento"
          autoComplete="address-line2"
          defaultValue={valores.complemento}
          erro={erros.complemento}
        />
        <Campo
          rotulo="Bairro"
          name="bairro"
          required
          defaultValue={valores.bairro}
          erro={erros.bairro}
        />
        <Campo
          rotulo="Cidade"
          name="cidade"
          autoComplete="address-level2"
          required
          defaultValue={valores.cidade}
          erro={erros.cidade}
        />
        <div className="ui-campo">
          <label className="ui-campo__rotulo" htmlFor="checkout-uf">
            Estado
          </label>
          <select
            id="checkout-uf"
            name="uf"
            className="ui-campo__entrada"
            autoComplete="address-level1"
            required
            defaultValue={valores.uf}
            aria-invalid={erros.uf ? true : undefined}
          >
            <option value="">Escolha</option>
            {ufs.map((uf) => (
              <option key={uf} value={uf}>
                {uf}
              </option>
            ))}
          </select>
          {erros.uf ? (
            <p className="ui-campo__erro" role="alert">
              {erros.uf}
            </p>
          ) : null}
        </div>
      </fieldset>

      <fieldset className="checkout__grupo">
        <legend>Pagamento</legend>
        {metodos.map((metodo) => (
          <label key={metodo.valor} className="checkout__opcao">
            <input
              type="radio"
              name="metodoPagamento"
              value={metodo.valor}
              defaultChecked={valores.metodoPagamento === metodo.valor}
            />{' '}
            {metodo.rotulo}
          </label>
        ))}
        {erros.metodoPagamento ? (
          <p className="ui-campo__erro" role="alert">
            {erros.metodoPagamento}
          </p>
        ) : null}
      </fieldset>

      {verificacao ? (
        <DesafioHumano chaveSite={verificacao.chaveSite} aoMudar={setDesafioPronto} />
      ) : null}

      <Botao type="submit" largo disabled={pendente || (verificacao !== null && !desafioPronto)}>
        {pendente
          ? 'Finalizando...'
          : `Finalizar pedido (${formatarCentavos(estado.totalCentavos)})`}
      </Botao>
    </form>
  );
}
