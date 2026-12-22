import type { ReactNode } from 'react';
import { Moldura } from '../../componentes/moldura';

export default function LayoutMaster({ children }: { children: ReactNode }) {
  return <Moldura>{children}</Moldura>;
}
