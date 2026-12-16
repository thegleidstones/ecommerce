import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Configuracao } from '../../config/configuracao.js';

/*
 * Armazenamento de arquivos (R2 em produção, MinIO no compose), pela API S3.
 * Regras (revisão de segurança do catálogo):
 *   * caminhos sempre de infra/armazenamento/caminhos.ts (loja do contexto, UUIDs validados);
 *   * envio direto do navegador por PUT assinado (o R2 não aceita POST com política), com
 *     Content-Type e Content-Length na assinatura e validade curta;
 *   * erro do SDK nunca é registrado inteiro (leva a requisição assinada): vira ErroArmazenamento
 *     só com o nome e o status HTTP.
 */

export const ARMAZENAMENTO = Symbol('ARMAZENAMENTO');

export class ErroArmazenamento extends Error {
  constructor(
    readonly tipo: string,
    readonly status: number | undefined,
  ) {
    super(`Falha no armazenamento: ${tipo}${status ? ` (HTTP ${status})` : ''}`);
    this.name = 'ErroArmazenamento';
  }
}

export class ArquivoGrandeDemaisError extends Error {
  constructor() {
    super('Arquivo maior que o limite.');
    this.name = 'ArquivoGrandeDemaisError';
  }
}

export interface EnvioAssinado {
  url: string;
  cabecalhos: Record<string, string>;
  expiraEm: Date;
}

export interface MetadadosArquivo {
  tamanho: number;
  tipo: string | null;
}

export interface Armazenamento {
  urlEnvio(
    caminho: string,
    tipo: string,
    tamanho: number,
    validadeSeg: number,
  ): Promise<EnvioAssinado>;
  /** null se o arquivo não existe. */
  metadados(caminho: string): Promise<MetadadosArquivo | null>;
  /** Lê no máximo `limite` bytes; acima disso, ArquivoGrandeDemaisError. */
  baixar(caminho: string, limite: number): Promise<Buffer>;
  gravar(caminho: string, corpo: Buffer, tipo: string, cacheControl: string): Promise<void>;
  apagar(caminhos: string[]): Promise<void>;
}

function semDetalhes(erro: unknown): ErroArmazenamento {
  const e = erro as { name?: unknown; $metadata?: { httpStatusCode?: unknown } } | null;
  const status = e?.$metadata?.httpStatusCode;
  return new ErroArmazenamento(
    typeof e?.name === 'string' ? e.name : 'desconhecido',
    typeof status === 'number' ? status : undefined,
  );
}

export class ArmazenamentoS3 implements Armazenamento {
  private readonly interno: S3Client;
  /** Só assina URLs (nenhuma chamada de rede): o host público entra na assinatura. */
  private readonly publico: S3Client;

  constructor(
    private readonly bucket: string,
    opcoes: {
      endpoint: string;
      endpointPublico: string;
      regiao: string;
      chaveAcesso: string;
      chaveSecreta: string;
    },
  ) {
    const comum = {
      region: opcoes.regiao,
      forcePathStyle: true,
      credentials: { accessKeyId: opcoes.chaveAcesso, secretAccessKey: opcoes.chaveSecreta },
      // Só envia checksum quando a operação exige (compatível com R2 e MinIO).
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      responseChecksumValidation: 'WHEN_REQUIRED' as const,
      // Armazenamento lento não prende requisições nem jobs indefinidamente.
      requestHandler: { connectionTimeout: 3_000, requestTimeout: 15_000 },
      maxAttempts: 2,
    };
    this.interno = new S3Client({ ...comum, endpoint: opcoes.endpoint });
    this.publico = new S3Client({ ...comum, endpoint: opcoes.endpointPublico });
  }

  async urlEnvio(caminho: string, tipo: string, tamanho: number, validadeSeg: number) {
    try {
      const url = await getSignedUrl(
        this.publico,
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: caminho,
          ContentType: tipo,
          ContentLength: tamanho,
        }),
        { expiresIn: validadeSeg, signableHeaders: new Set(['content-type', 'content-length']) },
      );
      return {
        url,
        cabecalhos: { 'Content-Type': tipo, 'Content-Length': String(tamanho) },
        expiraEm: new Date(Date.now() + validadeSeg * 1000),
      };
    } catch (erro) {
      throw semDetalhes(erro);
    }
  }

  async metadados(caminho: string): Promise<MetadadosArquivo | null> {
    try {
      const resposta = await this.interno.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: caminho }),
      );
      return { tamanho: resposta.ContentLength ?? 0, tipo: resposta.ContentType ?? null };
    } catch (erro) {
      const status = (erro as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      if (status === 404) return null;
      throw semDetalhes(erro);
    }
  }

  async baixar(caminho: string, limite: number): Promise<Buffer> {
    let corpo: AsyncIterable<Uint8Array>;
    try {
      const resposta = await this.interno.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: caminho }),
      );
      if ((resposta.ContentLength ?? 0) > limite) throw new ArquivoGrandeDemaisError();
      corpo = resposta.Body as AsyncIterable<Uint8Array>;
    } catch (erro) {
      if (erro instanceof ArquivoGrandeDemaisError) throw erro;
      throw semDetalhes(erro);
    }
    const partes: Buffer[] = [];
    let total = 0;
    try {
      for await (const parte of corpo) {
        total += parte.length;
        if (total > limite) throw new ArquivoGrandeDemaisError();
        partes.push(Buffer.from(parte));
      }
    } catch (erro) {
      if (erro instanceof ArquivoGrandeDemaisError) throw erro;
      throw semDetalhes(erro);
    }
    return Buffer.concat(partes);
  }

  async gravar(caminho: string, corpo: Buffer, tipo: string, cacheControl: string) {
    try {
      await this.interno.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: caminho,
          Body: corpo,
          ContentType: tipo,
          CacheControl: cacheControl,
        }),
      );
    } catch (erro) {
      throw semDetalhes(erro);
    }
  }

  async apagar(caminhos: string[]) {
    if (caminhos.length === 0) return;
    try {
      await this.interno.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: caminhos.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    } catch (erro) {
      throw semDetalhes(erro);
    }
  }
}

/** null quando o armazenamento não está configurado (fora de produção): rotas de imagem dão 503. */
export function criarArmazenamento(config: Configuracao): Armazenamento | null {
  const {
    ARMAZENAMENTO_ENDPOINT: endpoint,
    ARMAZENAMENTO_ENDPOINT_PUBLICO: endpointPublico,
    ARMAZENAMENTO_BUCKET: bucket,
    ARMAZENAMENTO_CHAVE_ACESSO: chaveAcesso,
    ARMAZENAMENTO_CHAVE_SECRETA: chaveSecreta,
  } = config;
  if (!endpoint || !bucket || !chaveAcesso || !chaveSecreta) return null;
  return new ArmazenamentoS3(bucket, {
    endpoint,
    endpointPublico: endpointPublico ?? endpoint,
    regiao: config.ARMAZENAMENTO_REGIAO,
    chaveAcesso,
    chaveSecreta,
  });
}
