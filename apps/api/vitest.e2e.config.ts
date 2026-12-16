import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Testes com Postgres real (Testcontainers, preparado em test/global-setup.ts) e Redis (REDIS_URL).
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.e2e.spec.ts', 'test/**/*.e2e.spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-ambiente.ts'],
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
