import {
  type EnvioImagemResposta,
  envioImagemRespostaSchema,
  imagemRespostaSchema,
  type ImagemResposta,
  type SolicitarEnvioImagemEntrada,
  solicitarEnvioImagemEntradaSchema,
} from '@ecommerce/contratos';
import type { z } from 'zod';
import type { ClienteApi } from './api';

/**
 * Cabeçalhos que o navegador não deixa definir (ele mesmo calcula). O Content-Length assinado
 * confere porque o navegador envia exatamente o tamanho do arquivo declarado.
 */
const CABECALHOS_DO_NAVEGADOR = new Set(['content-length', 'host', 'connection']);

export function cabecalhosParaEnvio(cabecalhos: Record<string, string>): [string, string][] {
  return Object.entries(cabecalhos).filter(
    ([nome]) => !CABECALHOS_DO_NAVEGADOR.has(nome.toLowerCase()),
  );
}

export class ErroEnvioArquivo extends Error {
  constructor(readonly status: number) {
    super(
      status === 0
        ? 'Não foi possível enviar o arquivo. Verifique a conexão.'
        : `O armazenamento recusou o arquivo (${status}).`,
    );
    this.name = 'ErroEnvioArquivo';
  }
}

/**
 * PUT direto no armazenamento com a URL assinada. Usa XMLHttpRequest para ter progresso.
 * A URL é um segredo de curta duração: não vai para log nem para mensagens de erro.
 */
export function enviarArquivo(
  envio: Pick<EnvioImagemResposta, 'url' | 'cabecalhos'>,
  arquivo: Blob,
  aoProgresso?: (fracao: number) => void,
): Promise<void> {
  return new Promise((resolver, rejeitar) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', envio.url);
    for (const [nome, valor] of cabecalhosParaEnvio(envio.cabecalhos)) {
      xhr.setRequestHeader(nome, valor);
    }
    xhr.upload.onprogress = (evento) => {
      if (evento.lengthComputable) aoProgresso?.(evento.loaded / evento.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolver();
      else rejeitar(new ErroEnvioArquivo(xhr.status));
    };
    xhr.onerror = () => rejeitar(new ErroEnvioArquivo(0));
    xhr.onabort = () => rejeitar(new ErroEnvioArquivo(0));
    xhr.send(arquivo);
  });
}

/** Monta e valida (pelo contrato) o pedido de envio a partir do arquivo escolhido. */
export function pedidoDeEnvio(
  arquivo: Pick<File, 'type' | 'size'>,
  extra: Pick<SolicitarEnvioImagemEntrada, 'opcaoValorId' | 'textoAlternativo'> = {},
): { ok: true; entrada: SolicitarEnvioImagemEntrada } | { ok: false; mensagem: string } {
  const validado = solicitarEnvioImagemEntradaSchema.safeParse({
    tipo: arquivo.type,
    tamanhoBytes: arquivo.size,
    ...extra,
  });
  if (validado.success) return { ok: true, entrada: validado.data };
  return { ok: false, mensagem: mensagemDoProblemaDeEnvio(validado.error) };
}

/** Mensagem do primeiro problema de um pedido de envio recusado pelo contrato. */
export function mensagemDoProblemaDeEnvio(erro: z.ZodError): string {
  const problema = erro.issues[0];
  return problema?.path[0] === 'tipo'
    ? 'Use imagens JPEG, PNG ou WebP.'
    : (problema?.message ?? 'Arquivo inválido.');
}

export interface DependenciasEnvio {
  api: ClienteApi;
  enviar?: typeof enviarArquivo;
}

/** Rotas de um fluxo de envio: onde pedir a URL assinada e como confirmar a imagem enviada. */
export interface CaminhosEnvio {
  solicitar: string;
  confirmar: (imagemId: string) => string;
}

/**
 * Fluxo completo, comum às imagens do produto e da aparência: pede a URL assinada (nova imagem ou
 * substituição), envia o arquivo e confirma. Depois disso a imagem fica "processando" até o worker
 * gerar as versões.
 */
export async function enviarPorCaminhos<S extends z.ZodType>(
  deps: DependenciasEnvio,
  caminhos: CaminhosEnvio,
  respostaSchema: S,
  arquivo: File,
  entrada: SolicitarEnvioImagemEntrada,
  aoProgresso?: (fracao: number) => void,
): Promise<z.output<S>> {
  const envio = await deps.api.requisitar(caminhos.solicitar, envioImagemRespostaSchema, {
    metodo: 'POST',
    corpo: entrada,
  });
  await (deps.enviar ?? enviarArquivo)(envio, arquivo, aoProgresso);
  return deps.api.requisitar(caminhos.confirmar(envio.imagemId), respostaSchema, {
    metodo: 'POST',
  });
}

export function enviarImagem(
  deps: DependenciasEnvio,
  destino: { produtoId: string } | { substituirImagemId: string },
  arquivo: File,
  entrada: SolicitarEnvioImagemEntrada,
  aoProgresso?: (fracao: number) => void,
): Promise<ImagemResposta> {
  const solicitar =
    'produtoId' in destino
      ? `/painel/produtos/${destino.produtoId}/imagens/envio`
      : `/painel/imagens/${destino.substituirImagemId}/substituir`;
  return enviarPorCaminhos(
    deps,
    { solicitar, confirmar: (id) => `/painel/imagens/${id}/confirmar` },
    imagemRespostaSchema,
    arquivo,
    entrada,
    aoProgresso,
  );
}
