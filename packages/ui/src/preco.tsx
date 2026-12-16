import { classes, formatarCentavos, precoExibido } from './formatos.js';

export interface PrecoProps {
  precoCentavos: number;
  precoPromocionalCentavos?: number | null;
  /** "a partir de" na listagem, quando as variações têm preços diferentes. */
  aPartirDe?: boolean;
  tamanho?: 'normal' | 'grande';
  className?: string;
}

export function Preco({
  precoCentavos,
  precoPromocionalCentavos,
  aPartirDe = false,
  tamanho = 'normal',
  className,
}: PrecoProps) {
  const { atualCentavos, cheioCentavos } = precoExibido(precoCentavos, precoPromocionalCentavos);
  return (
    <p className={classes('ui-preco', tamanho === 'grande' && 'ui-preco--grande', className)}>
      {cheioCentavos !== null ? (
        <>
          <span className="ui-oculto">De </span>
          <s className="ui-preco__cheio">{formatarCentavos(cheioCentavos)}</s>
          <span className="ui-oculto"> por </span>
        </>
      ) : null}
      {aPartirDe ? <span className="ui-preco__a-partir">a partir de </span> : null}
      <span className="ui-preco__atual">{formatarCentavos(atualCentavos)}</span>
    </p>
  );
}
