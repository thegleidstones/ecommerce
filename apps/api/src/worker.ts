import 'reflect-metadata';
import { falhaAoIniciar, iniciar } from './bootstrap.js';
import { WorkerModule } from './worker.module.js';

await iniciar('worker', (configuracao) => WorkerModule.registrar(configuracao)).catch(
  falhaAoIniciar,
);
