/** Corpo como texto, ou null se passar do teto em bytes (lido em partes; o resto é descartado). */
export async function lerComTeto(resposta: Response, teto: number): Promise<string | null> {
  const declarado = Number(resposta.headers.get('content-length'));
  if (Number.isFinite(declarado) && declarado > teto) {
    await resposta.body?.cancel();
    return null;
  }
  if (!resposta.body) return '';
  const partes: Uint8Array[] = [];
  let total = 0;
  for await (const parte of resposta.body as AsyncIterable<Uint8Array>) {
    total += parte.byteLength;
    if (total > teto) {
      await resposta.body.cancel().catch(() => undefined);
      return null;
    }
    partes.push(parte);
  }
  return Buffer.concat(partes).toString('utf8');
}
