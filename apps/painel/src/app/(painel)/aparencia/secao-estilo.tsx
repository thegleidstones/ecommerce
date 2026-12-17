'use client';

import {
  FONTES_TEMA,
  MODELOS_CABECALHO,
  MODELOS_RODAPE,
  PILHAS_FONTE,
  RAIOS_BORDA_PX,
  RAIOS_BORDA_TEMA,
} from '@ecommerce/contratos';
import type { ReactNode } from 'react';
import { useWatch } from 'react-hook-form';
import { Campo } from '../../../componentes/campo';
import {
  ROTULO_CABECALHO,
  ROTULO_FONTE_TEMA,
  ROTULO_RAIO_BORDA,
  ROTULO_RODAPE,
} from '../../../lib/textos';
import type { FormularioTema } from './tipos';

function Opcoes<V extends string>({
  formulario,
  nome,
  legenda,
  valores,
  rotulos,
  amostra,
}: {
  formulario: FormularioTema;
  nome: 'raioBorda' | 'cabecalho' | 'rodape';
  legenda: string;
  valores: readonly V[];
  rotulos: Record<V, string>;
  amostra?: (valor: V) => ReactNode;
}) {
  return (
    <fieldset className="grupo">
      <legend>{legenda}</legend>
      <div className="pilha" style={{ gap: 'var(--espaco-1)' }}>
        {valores.map((valor) => (
          <label key={valor} className="caixa">
            <input type="radio" value={valor} {...formulario.register(nome)} />
            {amostra?.(valor)}
            {rotulos[valor]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function SecaoEstilo({ formulario }: { formulario: FormularioTema }) {
  const [fonteTitulos, fonteTexto] = useWatch({
    control: formulario.control,
    name: ['fonteTitulos', 'fonteTexto'],
  });
  const erros = formulario.formState.errors;

  return (
    <section className="secao" aria-labelledby="titulo-estilo">
      <h2 id="titulo-estilo">Fontes e estilo</h2>
      <div className="grade-campos">
        <Campo id="fonte-titulos" rotulo="Fonte dos títulos" erro={erros.fonteTitulos?.message}>
          {(a) => (
            <>
              <select {...a} {...formulario.register('fonteTitulos')}>
                {FONTES_TEMA.map((f) => (
                  <option key={f} value={f}>
                    {ROTULO_FONTE_TEMA[f]}
                  </option>
                ))}
              </select>
              <p
                className="amostra-fonte amostra-fonte-titulo"
                style={{ fontFamily: PILHAS_FONTE[fonteTitulos] }}
                aria-hidden="true"
              >
                Coleção de verão
              </p>
            </>
          )}
        </Campo>
        <Campo id="fonte-texto" rotulo="Fonte dos textos" erro={erros.fonteTexto?.message}>
          {(a) => (
            <>
              <select {...a} {...formulario.register('fonteTexto')}>
                {FONTES_TEMA.map((f) => (
                  <option key={f} value={f}>
                    {ROTULO_FONTE_TEMA[f]}
                  </option>
                ))}
              </select>
              <p
                className="amostra-fonte"
                style={{ fontFamily: PILHAS_FONTE[fonteTexto] }}
                aria-hidden="true"
              >
                Vestido midi de linho, tecido leve e caimento solto.
              </p>
            </>
          )}
        </Campo>
        <Opcoes
          formulario={formulario}
          nome="raioBorda"
          legenda="Cantos de botões e cartões"
          valores={RAIOS_BORDA_TEMA}
          rotulos={ROTULO_RAIO_BORDA}
          amostra={(valor) => (
            <span
              className="amostra-raio"
              style={{ borderRadius: `${RAIOS_BORDA_PX[valor]}px` }}
              aria-hidden="true"
            />
          )}
        />
        <div />
        <Opcoes
          formulario={formulario}
          nome="cabecalho"
          legenda="Modelo do cabeçalho"
          valores={MODELOS_CABECALHO}
          rotulos={ROTULO_CABECALHO}
        />
        <Opcoes
          formulario={formulario}
          nome="rodape"
          legenda="Modelo do rodapé"
          valores={MODELOS_RODAPE}
          rotulos={ROTULO_RODAPE}
        />
      </div>
    </section>
  );
}
