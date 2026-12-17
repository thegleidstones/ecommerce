/*
 * Validador do BR Code (Pix copia e cola; fatia 4b, decisão 0006). Formato EMV MPM: campos TLV com
 * id de 2 dígitos, tamanho de 2 dígitos e valor, terminando no CRC16 (campo 63). O consumidor da
 * cobrança exige um BR Code válido de todo provedor real antes de gravar o código e mostrá-lo.
 * Não confere a chave Pix em si (formato de e-mail, CPF etc.): isso é do banco do pagador.
 */

const GUI_PIX = 'br.gov.bcb.pix';
const VALOR = /^\d{1,10}(\.\d{1,2})?$/;

interface Campo {
  id: string;
  valor: string;
}

/** Campos TLV do texto, ou null se algum id/tamanho não for numérico ou sobrar texto. */
function lerTlv(texto: string): Campo[] | null {
  const campos: Campo[] = [];
  let i = 0;
  while (i < texto.length) {
    const id = texto.slice(i, i + 2);
    const tamanho = texto.slice(i + 2, i + 4);
    if (!/^\d{2}$/.test(id) || !/^\d{2}$/.test(tamanho)) return null;
    const n = Number(tamanho);
    const valor = texto.slice(i + 4, i + 4 + n);
    if (valor.length !== n) return null;
    campos.push({ id, valor });
    i += 4 + n;
  }
  return campos;
}

/** CRC16-CCITT (polinômio 0x1021, valor inicial 0xFFFF), em 4 hexadecimais maiúsculos. */
export function crc16Ccitt(texto: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(texto, 'utf8')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** true só para um BR Code Pix bem formado com o CRC correto. Função pura. */
export function validarBrCode(codigo: string): boolean {
  if (typeof codigo !== 'string' || codigo.length < 8 || codigo.length > 512) return false;
  // Só ASCII imprimível: o tamanho de cada campo conta caracteres, e o contrato não aceita outros.
  if (!/^[\x20-\x7E]+$/.test(codigo)) return false;
  const campos = lerTlv(codigo);
  if (!campos || campos.length < 2) return false;

  if (campos[0]!.id !== '00' || campos[0]!.valor !== '01') return false;
  const ultimo = campos[campos.length - 1]!;
  if (ultimo.id !== '63' || !/^[0-9A-Fa-f]{4}$/.test(ultimo.valor)) return false;
  if (campos.slice(0, -1).some((c) => c.id === '63')) return false;
  // O CRC cobre tudo até "6304", inclusive.
  if (crc16Ccitt(codigo.slice(0, -4)) !== ultimo.valor.toUpperCase()) return false;

  const porId = new Map<string, string>();
  for (const campo of campos) {
    if (porId.has(campo.id)) return false;
    porId.set(campo.id, campo.valor);
  }

  const conta = porId.get('26');
  if (conta === undefined) return false;
  const subcampos = lerTlv(conta);
  if (!subcampos) return false;
  const sub = new Map(subcampos.map((c) => [c.id, c.valor]));
  if (sub.get('00')?.toLowerCase() !== GUI_PIX) return false;
  if (!sub.get('01') && !sub.get('25')) return false;

  if (!porId.get('52') || porId.get('53') !== '986' || porId.get('58') !== 'BR') return false;
  if (!porId.get('59') || !porId.get('60')) return false;
  const valor = porId.get('54');
  if (valor !== undefined && !VALOR.test(valor)) return false;
  return true;
}
