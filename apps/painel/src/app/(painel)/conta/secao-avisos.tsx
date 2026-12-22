'use client';

import type { AvisosConta } from '@ecommerce/contratos';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { type ClienteApi, clienteDaLoja, mensagemDeErro } from '../../../lib/api';
import { lerAvisosConta, salvarAvisosConta } from '../../../lib/avisos-conta';
import { useSessao } from '../../../lib/sessao';

type Carga =
  | { tipo: 'carregando' }
  | { tipo: 'erro'; mensagem: string }
  | { tipo: 'pronta'; avisos: AvisosConta };

/** Avisos por e-mail (etapa 6, fatia 4c): a escolha é da pessoa e vale só para a loja aberta. */
export function SecaoAvisos() {
  const { loja } = useSessao();
  const api = useMemo(() => clienteDaLoja(loja.id), [loja.id]);
  const [carga, setCarga] = useState<Carga>({ tipo: 'carregando' });

  const carregar = useCallback(
    () =>
      lerAvisosConta(api).then(
        (avisos) => setCarga({ tipo: 'pronta', avisos }),
        (falha: unknown) => setCarga({ tipo: 'erro', mensagem: mensagemDeErro(falha) }),
      ),
    [api],
  );
  useEffect(() => void carregar(), [carregar]);

  return (
    <section className="secao" aria-labelledby="titulo-avisos">
      <h2 id="titulo-avisos">Avisos por e-mail</h2>
      <p>
        Loja: <strong>{loja.nome}</strong>
      </p>
      {carga.tipo === 'carregando' ? <Carregando /> : null}
      {carga.tipo === 'erro' ? (
        <Aviso tipo="erro">
          <p>Não foi possível carregar os avisos: {carga.mensagem}</p>
          <Botao
            onClick={() => {
              setCarga({ tipo: 'carregando' });
              void carregar();
            }}
          >
            Tentar de novo
          </Botao>
        </Aviso>
      ) : null}
      {carga.tipo === 'pronta' ? <FormularioAvisos api={api} salvos={carga.avisos} /> : null}
    </section>
  );
}

function FormularioAvisos({ api, salvos }: { api: ClienteApi; salvos: AvisosConta }) {
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const formulario = useForm<AvisosConta>({ defaultValues: salvos });
  const { isDirty, isSubmitting } = formulario.formState;

  async function salvar(corpo: AvisosConta) {
    setErro(null);
    setSucesso(null);
    try {
      const atual = await salvarAvisosConta(api, corpo);
      formulario.reset(atual);
      setSucesso(
        atual.pedidoPago
          ? 'Salvo: você recebe um e-mail a cada pedido pago.'
          : 'Salvo: você não recebe mais o e-mail de pedido pago.',
      );
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      className="pilha"
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {sucesso && !isDirty ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
      <div>
        <label className="caixa">
          <input
            type="checkbox"
            aria-describedby="dica-avisos"
            {...formulario.register('pedidoPago')}
          />
          Receber um e-mail a cada pedido pago
        </label>
        <p id="dica-avisos" className="dica">
          Avisos de problema com pagamento ou envio sempre são enviados.
        </p>
      </div>
      <div className="linha">
        <Botao type="submit" variante="primario" ocupado={isSubmitting} disabled={!isDirty}>
          {isSubmitting ? 'Salvando…' : 'Salvar avisos'}
        </Botao>
      </div>
    </form>
  );
}
