import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globais.css';

export const metadata: Metadata = {
  title: 'Master',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function LayoutRaiz({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
