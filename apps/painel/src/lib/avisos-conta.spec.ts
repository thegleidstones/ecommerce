import { expect, it, vi } from 'vitest';
import { criarClienteApi } from './api';
import { lerAvisosConta, salvarAvisosConta } from './avisos-conta';

it('lê com GET e grava com PUT em /painel/conta/avisos', async () => {
  const chamadas: unknown[] = [];
  const buscar = vi.fn<typeof fetch>((url, init) => {
    chamadas.push([
      init?.method,
      new URL(url instanceof Request ? url.url : url.toString()).pathname,
      init?.body,
    ]);
    return Promise.resolve(new Response('{"pedidoPago":false}', { status: 200 }));
  });
  const api = criarClienteApi({ baseUrl: 'https://api.exemplo.test', buscar });
  expect(await lerAvisosConta(api)).toEqual({ pedidoPago: false });
  await salvarAvisosConta(api, { pedidoPago: false });
  expect(chamadas).toEqual([
    ['GET', '/painel/conta/avisos', undefined],
    ['PUT', '/painel/conta/avisos', '{"pedidoPago":false}'],
  ]);
});
