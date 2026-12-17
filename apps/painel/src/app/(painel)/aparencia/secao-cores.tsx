'use client';

import { corHexSchema, type CoresTema } from '@ecommerce/contratos';
import { useWatch } from 'react-hook-form';
import { Campo } from '../../../componentes/campo';
import { problemasContraste } from '../../../lib/aparencia';
import { ROTULO_COR_TEMA } from '../../../lib/textos';
import type { FormularioTema } from './tipos';

const CORES: readonly (keyof CoresTema)[] = ['fundo', 'texto', 'primaria', 'textoSobrePrimaria'];

const ROTULO_PAR: Record<string, string> = {
  'texto/fundo': 'Texto sobre o fundo',
  'textoSobrePrimaria/primaria': 'Texto dos botões sobre a cor principal',
  'primaria/fundo': 'Cor principal sobre o fundo (links)',
};

export function SecaoCores({ formulario }: { formulario: FormularioTema }) {
  const cores = useWatch({ control: formulario.control, name: 'cores' });
  const erros = formulario.formState.errors.cores;
  const pares = problemasContraste(cores);
  // O contraste depende do par: mudar uma cor revalida as outras.
  const revalidar = () => void formulario.trigger('cores');

  return (
    <section className="secao" aria-labelledby="titulo-cores">
      <h2 id="titulo-cores">Cores</h2>
      <div className="grade-campos">
        {CORES.map((nome) => {
          const valor = cores[nome];
          const valida = corHexSchema.safeParse(valor);
          return (
            <Campo
              key={nome}
              id={`cor-${nome}`}
              rotulo={ROTULO_COR_TEMA[nome]}
              erro={erros?.[nome]?.message}
            >
              {(a) => (
                <div className="cor-entrada">
                  <input
                    type="color"
                    aria-label={`Escolher: ${ROTULO_COR_TEMA[nome]}`}
                    value={valida.success ? valida.data : '#000000'}
                    onChange={(e) => {
                      formulario.setValue(`cores.${nome}`, e.target.value, { shouldDirty: true });
                      revalidar();
                    }}
                  />
                  <input
                    {...a}
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={7}
                    placeholder="#rrggbb"
                    {...formulario.register(`cores.${nome}`, { onChange: revalidar })}
                  />
                </div>
              )}
            </Campo>
          );
        })}
      </div>
      <h3 className="aparencia-subtitulo">Contraste</h3>
      <ul className="contrastes">
        {pares.map((par) => (
          <li key={`${par.texto}/${par.fundo}`}>
            <span>{ROTULO_PAR[`${par.texto}/${par.fundo}`]}</span>{' '}
            <span className="contraste-valor">
              {par.razao === null ? '—' : `${par.razao.toFixed(2)}:1`} (mínimo {par.minimo}:1)
            </span>{' '}
            <span className={par.ok ? 'etiqueta etiqueta-sucesso' : 'etiqueta etiqueta-alerta'}>
              {par.ok ? 'Bom' : 'Insuficiente'}
            </span>
          </li>
        ))}
      </ul>
      <p className="dica">
        Contraste baixo dificulta a leitura, principalmente no celular e ao sol. A loja só aceita
        cores com o contraste mínimo.
      </p>
    </section>
  );
}
