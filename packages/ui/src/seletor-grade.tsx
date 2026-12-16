import { classes } from './formatos.js';

export interface ValorGrade {
  id: string;
  rotulo: string;
  /** Nenhuma variação com este valor tem estoque: aparece riscado e não seleciona. */
  esgotado: boolean;
}

export interface SeletorGradeProps {
  /** Nome da opção ("Tamanho", "Cor"), usado como legenda. */
  legenda: string;
  /** Nome do grupo de rádios (único na página). */
  nome: string;
  valores: ValorGrade[];
  selecionado?: string | null;
  /** Só em componente de cliente. Sem ele, o grupo funciona como formulário comum. */
  aoSelecionar?: (valorId: string) => void;
  className?: string;
}

/**
 * Grade de tamanho ou cor com rádios nativos (teclado e leitor de tela de graça). Sem estado:
 * quem usa guarda a escolha.
 */
export function SeletorGrade({
  legenda,
  nome,
  valores,
  selecionado,
  aoSelecionar,
  className,
}: SeletorGradeProps) {
  return (
    <fieldset className={classes('ui-grade', className)}>
      <legend className="ui-grade__legenda">{legenda}</legend>
      <div className="ui-grade__valores">
        {valores.map((valor) => (
          <label
            key={valor.id}
            className={classes('ui-grade__valor', valor.esgotado && 'ui-grade__valor--esgotado')}
          >
            <input
              type="radio"
              name={nome}
              value={valor.id}
              disabled={valor.esgotado}
              {...(aoSelecionar
                ? {
                    checked: selecionado === valor.id,
                    onChange: () => aoSelecionar(valor.id),
                  }
                : { defaultChecked: selecionado === valor.id })}
            />
            <span>{valor.rotulo}</span>
            {valor.esgotado ? <span className="ui-oculto"> (esgotado)</span> : null}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
