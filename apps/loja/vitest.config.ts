import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // 'server-only' só aceita ser importado no ambiente react-server do Next; no Vitest, módulo vazio.
  resolve: {
    alias: { 'server-only': fileURLToPath(new URL('./vitest-server-only.ts', import.meta.url)) },
  },
  test: { include: ['src/**/*.spec.ts'] },
});
