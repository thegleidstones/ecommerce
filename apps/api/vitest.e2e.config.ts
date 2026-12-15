import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Testes que precisam de Postgres e Redis reais (docker compose em infra/ ou serviços do CI).
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.e2e.spec.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
