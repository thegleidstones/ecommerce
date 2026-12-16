import { classes } from './formatos.js';

export function SeloEsgotado({ className }: { className?: string }) {
  return <span className={classes('ui-selo', 'ui-selo--esgotado', className)}>Esgotado</span>;
}
