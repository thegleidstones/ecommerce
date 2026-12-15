import { configBase } from '@ecommerce/config/eslint/base';
import { defineConfig } from 'eslint/config';

export default defineConfig(configBase(import.meta.dirname), {
  rules: {
    // Classes de módulo do NestJS são vazias por definição.
    '@typescript-eslint/no-extraneous-class': 'off',
  },
});
