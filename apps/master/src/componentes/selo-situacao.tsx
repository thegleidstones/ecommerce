import type { PessoaEquipe } from '@ecommerce/contratos';
import { situacaoDaPessoa } from '../lib/equipe';

export function SeloSituacao({ pessoa }: { pessoa: PessoaEquipe }) {
  const { rotulo, classe } = situacaoDaPessoa(pessoa);
  return <span className={classe}>{rotulo}</span>;
}
