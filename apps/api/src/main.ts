import 'reflect-metadata';
import { AppModule } from './app.module.js';
import { falhaAoIniciar, iniciar } from './bootstrap.js';

await iniciar('api', (configuracao) => AppModule.registrar(configuracao)).catch(falhaAoIniciar);
