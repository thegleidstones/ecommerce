import type { ReactNode } from 'react';
import { Moldura } from '../../componentes/moldura';

export default function LayoutPainel({ children }: { children: ReactNode }) {
  return <Moldura>{children}</Moldura>;
}
