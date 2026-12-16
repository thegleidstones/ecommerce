import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { FiltroExcecoes } from './filtro-excecoes.js';

/** Filtro global de exceções (API e worker). */
@Module({
  providers: [{ provide: APP_FILTER, useClass: FiltroExcecoes }],
})
export class ErrosModule {}
