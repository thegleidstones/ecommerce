import type { NextConfig } from 'next';

// Painel do lojista: aplicação estática (servida pela Cloudflare) que fala com a API por URL.
const config: NextConfig = {
  output: 'export',
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
};

export default config;
