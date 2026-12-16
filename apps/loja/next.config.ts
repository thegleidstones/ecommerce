import path from 'node:path';
import type { NextConfig } from 'next';

// Vitrine: SSR em Node, sem estado local (decisão 0005). A imagem do Docker usa o standalone.
const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  reactStrictMode: true,
  poweredByHeader: false,
  // As imagens já vêm em versões prontas (320/800/1600 px) do worker: sem otimizador.
  images: { unoptimized: true },
};

export default config;
