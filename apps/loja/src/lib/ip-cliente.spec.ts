import { describe, expect, it } from 'vitest';
import { IP_DESCONHECIDO, ipDoCliente } from './ip-cliente';

describe('ipDoCliente', () => {
  it('sem proxy confiável, não confia no cabeçalho', () => {
    expect(ipDoCliente('203.0.113.7', 0)).toBe(IP_DESCONHECIDO);
    expect(ipDoCliente(null, 1)).toBe(IP_DESCONHECIDO);
  });

  it('com 1 salto, lê o último item (o que o proxy viu)', () => {
    expect(ipDoCliente('203.0.113.7', 1)).toBe('203.0.113.7');
    // O cliente mandou um XFF forjado; o proxy acrescentou o IP real à direita.
    expect(ipDoCliente('1.1.1.1, 203.0.113.7', 1)).toBe('203.0.113.7');
  });

  it('com 2 saltos (CDN e proxy), lê o penúltimo', () => {
    expect(ipDoCliente('1.1.1.1, 203.0.113.7, 10.0.0.2', 2)).toBe('203.0.113.7');
    expect(ipDoCliente('2001:db8::1, 10.0.0.2', 2)).toBe('2001:db8::1');
  });

  it('item ausente ou que não é IP: desconhecido', () => {
    expect(ipDoCliente('203.0.113.7', 2)).toBe(IP_DESCONHECIDO);
    expect(ipDoCliente('não-é-ip', 1)).toBe(IP_DESCONHECIDO);
    expect(ipDoCliente('203.0.113.7:443', 1)).toBe(IP_DESCONHECIDO);
  });
});
