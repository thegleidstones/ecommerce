import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Cifra segredos guardados no banco (hoje, o segredo do TOTP da equipe). Interface para trocar pelo
 * KMS (criptografia por envelope) quando a nuvem for decidida, sem mudar quem usa.
 */
export interface CofreSegredos {
  /** `contexto` amarra o texto cifrado ao dono (ex.: "totp:<usuario>"): não dá para trocar entre linhas. */
  cifrar(texto: string, contexto: string): string;
  decifrar(cifrado: string, contexto: string): string;
}

export const COFRE_SEGREDOS = Symbol('COFRE_SEGREDOS');

/**
 * AES-256-GCM com chave local versionada ("v1:<base64>"). Formato guardado:
 * "<versão>.<iv>.<tag>.<cifrado>" (base64url). A versão permite rodar a chave depois.
 */
export class CofreSegredosLocal implements CofreSegredos {
  private readonly versao: string;
  private readonly chave: Buffer;

  constructor(chaveConfigurada: string) {
    const [versao, base64] = chaveConfigurada.split(':');
    const chave = Buffer.from(base64 ?? '', 'base64');
    if (!versao || chave.length !== 32) throw new Error('CHAVE_SEGREDOS inválida.');
    this.versao = versao;
    this.chave = chave;
  }

  cifrar(texto: string, contexto: string): string {
    const iv = randomBytes(12);
    const cifra = createCipheriv('aes-256-gcm', this.chave, iv);
    cifra.setAAD(Buffer.from(contexto, 'utf8'));
    const cifrado = Buffer.concat([cifra.update(texto, 'utf8'), cifra.final()]);
    return [this.versao, iv, cifra.getAuthTag(), cifrado]
      .map((parte) => (typeof parte === 'string' ? parte : parte.toString('base64url')))
      .join('.');
  }

  decifrar(guardado: string, contexto: string): string {
    const [versao, iv, tag, cifrado] = guardado.split('.');
    if (versao !== this.versao || !iv || !tag || cifrado === undefined) {
      throw new Error('Segredo cifrado com chave desconhecida ou formato inválido.');
    }
    const etiqueta = Buffer.from(tag, 'base64url');
    // Tag do GCM sempre inteira (16 bytes): tag truncada enfraquece a autenticação.
    if (etiqueta.length !== 16) throw new Error('Segredo cifrado em formato inválido.');
    const decifra = createDecipheriv('aes-256-gcm', this.chave, Buffer.from(iv, 'base64url'), {
      authTagLength: 16,
    });
    decifra.setAAD(Buffer.from(contexto, 'utf8'));
    decifra.setAuthTag(etiqueta);
    return Buffer.concat([
      decifra.update(Buffer.from(cifrado, 'base64url')),
      decifra.final(),
    ]).toString('utf8');
  }
}
