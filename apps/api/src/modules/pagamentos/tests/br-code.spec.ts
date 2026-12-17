import { describe, expect, it } from 'vitest';
import { crc16Ccitt, validarBrCode } from '../br-code.js';
import { cobrancaFalsaDaChave } from '../provedor-pagamento-falso.js';

/** Exemplo do manual do BR Code do BACEN (Pix estático), com o CRC publicado (1D3D). */
const EXEMPLO_BACEN =
  '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR' +
  '5913Fulano de Tal6008BRASILIA62070503***63041D3D';

const tlv = (id: string, valor: string) => `${id}${String(valor.length).padStart(2, '0')}${valor}`;

/** Monta um BR Code com os campos dados e o CRC certo. */
function montar(campos: [string, string][]): string {
  const semCrc = campos.map(([id, v]) => tlv(id, v)).join('') + '6304';
  return semCrc + crc16Ccitt(semCrc);
}

const CONTA = tlv('00', 'br.gov.bcb.pix') + tlv('01', 'pix@exemplo.com.br');
const BASE: [string, string][] = [
  ['00', '01'],
  ['26', CONTA],
  ['52', '0000'],
  ['53', '986'],
  ['54', '70.00'],
  ['58', 'BR'],
  ['59', 'Loja Aurora'],
  ['60', 'SAO PAULO'],
  ['62', tlv('05', 'pedido1')],
];
const sem = (id: string) => BASE.filter(([i]) => i !== id);

describe('crc16Ccitt', () => {
  it('confere com o vetor padrão (123456789 → 29B1)', () => {
    expect(crc16Ccitt('123456789')).toBe('29B1');
  });
});

describe('validarBrCode', () => {
  it('aceita o exemplo oficial do BACEN', () => {
    expect(validarBrCode(EXEMPLO_BACEN)).toBe(true);
  });

  it('aceita um código dinâmico montado com valor e URL no lugar da chave', () => {
    expect(validarBrCode(montar(BASE))).toBe(true);
    const comUrl = tlv('00', 'BR.GOV.BCB.PIX') + tlv('25', 'pix.exemplo.com.br/qr/v2/abc');
    expect(validarBrCode(montar(BASE.map(([i, v]) => [i, i === '26' ? comUrl : v])))).toBe(true);
  });

  it('recusa CRC trocado', () => {
    expect(validarBrCode(EXEMPLO_BACEN.slice(0, -4) + '1D3E')).toBe(false);
    // Um caractere mudado antes do CRC.
    expect(validarBrCode(EXEMPLO_BACEN.replace('Fulano', 'Fulana'))).toBe(false);
  });

  it('recusa campo obrigatório faltando', () => {
    for (const id of ['26', '52', '53', '58', '59', '60']) {
      expect(validarBrCode(montar(sem(id))), id).toBe(false);
    }
  });

  it('recusa moeda, país ou valor fora do formato', () => {
    const com = (id: string, valor: string) =>
      montar(BASE.map(([i, v]) => [i, i === id ? valor : v]));
    expect(validarBrCode(com('53', '840'))).toBe(false);
    expect(validarBrCode(com('58', 'US'))).toBe(false);
    expect(validarBrCode(com('54', '70,00'))).toBe(false);
    expect(validarBrCode(com('54', '-1'))).toBe(false);
  });

  it('recusa TLV truncado ou com sobra', () => {
    expect(validarBrCode(EXEMPLO_BACEN.slice(0, 40))).toBe(false);
    expect(validarBrCode(`${EXEMPLO_BACEN}0`)).toBe(false);
    // Tamanho não numérico.
    expect(validarBrCode(montar(BASE).replace('5303986', '53x3986'))).toBe(false);
  });

  it('recusa GUI errada ou conta sem chave nem URL', () => {
    const outraGui = tlv('00', 'br.com.outro') + tlv('01', 'pix@exemplo.com.br');
    expect(validarBrCode(montar(BASE.map(([i, v]) => [i, i === '26' ? outraGui : v])))).toBe(false);
    const semChave = tlv('00', 'br.gov.bcb.pix');
    expect(validarBrCode(montar(BASE.map(([i, v]) => [i, i === '26' ? semChave : v])))).toBe(false);
  });

  it('recusa sem 00=01 no início ou com 63 fora do fim', () => {
    expect(validarBrCode(montar([['01', '12'], ...BASE.slice(1)]))).toBe(false);
    expect(validarBrCode(montar([BASE[1]!, BASE[0]!, ...BASE.slice(2)]))).toBe(false);
    const meio =
      BASE.slice(0, 3)
        .map(([i, v]) => tlv(i, v))
        .join('') + tlv('63', 'ABCD');
    const resto =
      BASE.slice(3)
        .map(([i, v]) => tlv(i, v))
        .join('') + '6304';
    expect(validarBrCode(meio + resto + crc16Ccitt(meio + resto))).toBe(false);
  });

  it('recusa campo repetido, texto não ASCII e vazio', () => {
    expect(validarBrCode(montar([...BASE.slice(0, 3), ['52', '0000'], ...BASE.slice(3)]))).toBe(
      false,
    );
    expect(validarBrCode(montar(BASE.map(([i, v]) => [i, i === '59' ? 'Loja Ação' : v])))).toBe(
      false,
    );
    expect(validarBrCode('')).toBe(false);
  });

  it('recusa o código do provedor falso', () => {
    const { pixCopiaCola } = cobrancaFalsaDaChave(
      '0a000000-0000-4000-8000-00000000000a',
      '0c000000-0000-4000-8000-00000000000c',
      7000,
    );
    expect(validarBrCode(pixCopiaCola)).toBe(false);
  });
});
