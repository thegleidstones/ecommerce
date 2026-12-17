import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  assinarWebhookFalso,
  CABECALHO_ASSINATURA_FALSO,
  chaveWebhookFalso,
  JANELA_WEBHOOK_FALSO_S,
  validarWebhookFalso,
} from '../provedor-pagamento-falso.js';

const CHAVE_HMAC = 'dGVzdGVzLXVuaXQtY2hhdmUtZG8taG1hYy0zMmJ5dGVz';
const chave = chaveWebhookFalso(CHAVE_HMAC);
const AGORA = Date.UTC(2026, 11, 17, 12, 0, 0);
const LOJA = '0a000000-0000-4000-8000-00000000000a';
const OUTRA_LOJA = '0b000000-0000-4000-8000-00000000000b';
const corpo = (dados: unknown = { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}` }) =>
  Buffer.from(JSON.stringify(dados));

const validar = (bruto: Buffer, assinatura: string | string[] | undefined, agora = AGORA) =>
  validarWebhookFalso(chave, LOJA, { [CABECALHO_ASSINATURA_FALSO]: assinatura }, bruto, agora);

describe('webhook do pagamento falso: assinatura', () => {
  it('a chave é derivada (HKDF) e diferente da CHAVE_HMAC', () => {
    expect(chave).toHaveLength(32);
    expect(chave.equals(Buffer.from(CHAVE_HMAC, 'base64'))).toBe(false);
  });

  it('aceita a assinatura válida e devolve o evento normalizado', () => {
    const eventoId = randomUUID();
    const idExterno = `falso_${randomUUID()}`;
    const bruto = corpo({ eventoId, idExterno });
    expect(validar(bruto, assinarWebhookFalso(chave, LOJA, bruto, AGORA))).toEqual({
      eventoExternoId: eventoId,
      idExterno,
    });
  });

  it('aceita dentro da janela nos dois sentidos e recusa fora dela', () => {
    const bruto = corpo();
    const janela = JANELA_WEBHOOK_FALSO_S * 1000;
    for (const desvio of [-janela, janela]) {
      expect(
        validar(bruto, assinarWebhookFalso(chave, LOJA, bruto, AGORA + desvio)),
      ).not.toBeNull();
    }
    for (const desvio of [-janela - 1000, janela + 1000]) {
      expect(validar(bruto, assinarWebhookFalso(chave, LOJA, bruto, AGORA + desvio))).toBeNull();
    }
  });

  it('recusa HMAC trocado, outra chave ou corpo alterado', () => {
    const bruto = corpo();
    const assinatura = assinarWebhookFalso(chave, LOJA, bruto, AGORA);
    const trocada = assinatura.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
    expect(validar(bruto, trocada)).toBeNull();
    const outra = assinarWebhookFalso(Buffer.alloc(32, 1), LOJA, bruto, AGORA);
    expect(validar(bruto, outra)).toBeNull();
    expect(validar(Buffer.concat([bruto, Buffer.from(' ')]), assinatura)).toBeNull();
    // HMAC da CHAVE_HMAC crua (sem a subchave) também é recusado.
    const t = Math.floor(AGORA / 1000);
    const crua = createHmac('sha256', Buffer.from(CHAVE_HMAC, 'base64'))
      .update(`${t}.${LOJA}.`)
      .update(bruto)
      .digest('hex');
    expect(validar(bruto, `t=${t},v1=${crua}`)).toBeNull();
  });

  it('recusa a assinatura feita para outra loja (reenvio para outro caminho)', () => {
    const bruto = corpo();
    expect(validar(bruto, assinarWebhookFalso(chave, OUTRA_LOJA, bruto, AGORA))).toBeNull();
  });

  it('recusa cabeçalho ausente, repetido ou malformado', () => {
    const bruto = corpo();
    const assinatura = assinarWebhookFalso(chave, LOJA, bruto, AGORA);
    expect(validar(bruto, undefined)).toBeNull();
    expect(validar(bruto, [assinatura, assinatura])).toBeNull();
    expect(validar(bruto, assinatura.toUpperCase())).toBeNull();
    expect(validar(bruto, `${assinatura},v2=abc`)).toBeNull();
    expect(validar(bruto, assinatura.slice(0, -2))).toBeNull();
    expect(validar(bruto, 't=abc,v1=00')).toBeNull();
  });

  it('recusa corpo fora do schema, mesmo bem assinado', () => {
    const casos: unknown[] = [
      { eventoId: 'x', idExterno: `falso_${randomUUID()}` },
      { eventoId: randomUUID(), idExterno: 'outro_123' },
      { eventoId: randomUUID(), idExterno: `falso_${randomUUID()}`, valorCentavos: 1 },
      [],
    ];
    for (const dados of casos) {
      const bruto = corpo(dados);
      expect(
        validar(bruto, assinarWebhookFalso(chave, LOJA, bruto, AGORA)),
        JSON.stringify(dados),
      ).toBe(null);
    }
    const naoJson = Buffer.from('{nao json');
    expect(validar(naoJson, assinarWebhookFalso(chave, LOJA, naoJson, AGORA))).toBeNull();
  });
});
