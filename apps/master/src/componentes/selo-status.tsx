import type { StatusLoja } from '@ecommerce/contratos';
import { CLASSE_STATUS_LOJA, ROTULO_STATUS_LOJA } from '../lib/textos';

export function SeloStatus({ status }: { status: StatusLoja }) {
  return <span className={CLASSE_STATUS_LOJA[status]}>{ROTULO_STATUS_LOJA[status]}</span>;
}
