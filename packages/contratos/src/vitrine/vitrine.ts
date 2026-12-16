import { z } from 'zod';
import { subdominioSchema } from '../lojas/lojas.js';
import { temaVitrineSchema } from '../tema/tema.js';

/*
 * Vitrine (decisão 0005, etapa 4a). A loja (Next.js) chama a API pelo servidor (BFF): o navegador
 * nunca fala com `api.` nas rotas /vitrine. Cada chamada leva o Host da loja e o IP do cliente em
 * cabeçalhos assinados com HMAC-SHA256 (chave CHAVE_VITRINE, só na loja e na API).
 */

export const CABECALHOS_VITRINE = {
  host: 'x-vitrine-host',
  ip: 'x-vitrine-ip',
  momento: 'x-vitrine-momento',
  assinatura: 'x-vitrine-assinatura',
} as const;

/** Tolerância entre o relógio da loja e o da API ao conferir a assinatura. */
export const VALIDADE_ASSINATURA_VITRINE_MS = 60_000;

export interface PartesAssinaturaVitrine {
  /** Milissegundos desde 1970, em texto (o mesmo valor do cabeçalho). */
  momento: string;
  metodo: string;
  /** Caminho com a query, exatamente como enviado (ex.: /vitrine/loja?x=1). */
  caminho: string;
  host: string;
  ip: string;
}

/**
 * Texto que a loja assina e a API confere. Uma linha por parte: nenhuma parte pode conter quebra
 * de linha (quem monta recusa), então duas combinações diferentes nunca geram o mesmo texto.
 */
export function textoAssinaturaVitrine(partes: PartesAssinaturaVitrine): string {
  const lista = [
    partes.momento,
    partes.metodo.toUpperCase(),
    partes.caminho,
    partes.host,
    partes.ip,
  ];
  if (lista.some((parte) => /[\r\n]/.test(parte))) {
    throw new Error('Parte da assinatura da vitrine com quebra de linha.');
  }
  return ['vitrine-v1', ...lista].join('\n');
}

/**
 * Subdomínio da loja a partir do Host (seção 7): `<subdominio>.<DOMINIO_LOJAS>`, com um único
 * rótulo antes do domínio. Ignora porta, maiúsculas e o ponto final. Devolve null para endereço
 * fora do domínio das lojas, com mais de um rótulo, inválido ou reservado (www, api, painel...).
 * A API usa na resolução; a loja usa para nem chamar a API com host de fora.
 * Domínio próprio do lojista entra depois (tabela dominios).
 */
export function subdominioDoHost(host: string, dominioLojas: string): string | null {
  let nome = host.trim().toLowerCase();
  if (nome.length === 0 || nome.length > 253 || nome.startsWith('[')) return null;
  nome = nome.replace(/:\d{1,5}$/, '').replace(/\.$/, '');
  const sufixo = `.${dominioLojas.toLowerCase()}`;
  if (!nome.endsWith(sufixo)) return null;
  const rotulo = nome.slice(0, -sufixo.length);
  if (rotulo.includes('.')) return null;
  const resultado = subdominioSchema.safeParse(rotulo);
  return resultado.success && resultado.data === rotulo ? rotulo : null;
}

/** Dados públicos da loja resolvida pelo endereço. Lista fechada do que pode sair. */
export const lojaVitrineSchema = z.object({
  id: z.uuid(),
  nome: z.string(),
  subdominio: z.string(),
  /** Tema publicado (ou o padrão, se a loja nunca publicou), com as URLs das imagens. */
  tema: temaVitrineSchema,
});
export type LojaVitrine = z.infer<typeof lojaVitrineSchema>;
