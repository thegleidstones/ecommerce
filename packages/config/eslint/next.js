import nextPlugin from '@next/eslint-plugin-next';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import { configBase } from './base.js';

/**
 * Configuração do ESLint para apps Next.js (painel, master, loja, site).
 * @param {string} tsconfigRootDir pasta do app (use import.meta.dirname)
 */
export function configNext(tsconfigRootDir) {
  return defineConfig(configBase(tsconfigRootDir), {
    plugins: { '@next/next': nextPlugin },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
    },
  });
}
