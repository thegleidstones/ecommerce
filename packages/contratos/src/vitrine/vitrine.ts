import { z } from 'zod';
import { subdominioSchema } from '../lojas/lojas.js';
import { metodoPagamentoSchema } from '../pedidos/pedidos.js';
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
  /** Token do carrinho do visitante (cookie da loja), quando houver. Entra na assinatura. */
  carrinho: 'x-vitrine-carrinho',
  /** Chave de idempotência do checkout (o cabeçalho padrão). Entra na assinatura (v3). */
  idempotencia: 'idempotency-key',
} as const;

/** Tolerância entre o relógio da loja e o da API ao conferir a assinatura. */
export const VALIDADE_ASSINATURA_VITRINE_MS = 60_000;

/** SHA-256 (hex) do corpo vazio: o `corpo` das chamadas sem corpo (GET, DELETE). */
export const RESUMO_CORPO_VAZIO =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export interface PartesAssinaturaVitrine {
  /** Milissegundos desde 1970, em texto (o mesmo valor do cabeçalho). */
  momento: string;
  metodo: string;
  /** Caminho com a query, exatamente como enviado (ex.: /vitrine/loja?x=1). */
  caminho: string;
  host: string;
  ip: string;
  /** SHA-256 (hex) dos bytes exatos do corpo; `RESUMO_CORPO_VAZIO` quando não há corpo. */
  corpo: string;
  /** Token do carrinho enviado em `x-vitrine-carrinho`; texto vazio quando não há. */
  carrinho: string;
  /** Valor do cabeçalho `Idempotency-Key` (checkout); texto vazio quando não há. */
  idempotencia: string;
}

/**
 * Texto que a loja assina e a API confere. Uma linha por parte: nenhuma parte pode conter quebra
 * de linha (quem monta recusa), então duas combinações diferentes nunca geram o mesmo texto.
 * v2 (fatia 5): o corpo e o token do carrinho entram, para que uma escrita interceptada não possa
 * ter o corpo trocado nem ser aplicada a outro carrinho.
 * v3 (4b, fatia 3b): a `Idempotency-Key` também entra, para a chave de uma tentativa de checkout
 * não poder ser trocada no caminho.
 */
export function textoAssinaturaVitrine(partes: PartesAssinaturaVitrine): string {
  const lista = [
    partes.momento,
    partes.metodo.toUpperCase(),
    partes.caminho,
    partes.host,
    partes.ip,
    partes.corpo,
    partes.carrinho,
    partes.idempotencia,
  ];
  if (lista.some((parte) => /[\r\n]/.test(parte))) {
    throw new Error('Parte da assinatura da vitrine com quebra de linha.');
  }
  return ['vitrine-v3', ...lista].join('\n');
}

/**
 * Formato da CHAVE_VITRINE (32 bytes em base64), o mesmo na API e na loja: uma chave que um lado
 * aceita e o outro recusa viraria 401 em toda chamada.
 */
export const FORMATO_CHAVE_VITRINE = /^[A-Za-z0-9+/]{43}=$/;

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
  /**
   * E-mail de contato público; null: a loja não informou. Padrão null: API ou cache anterior à
   * etapa 6, fatia 2b. O formato é conferido só ao gravar: aqui, não derruba o site.
   */
  emailContato: z.string().nullable().default(null),
});
export type LojaVitrine = z.infer<typeof lojaVitrineSchema>;

/**
 * Desafio anti-robô do checkout (etapa 5, fatia 7). `chaveSite` é pública (aparece na página). A API
 * é a única fonte: a loja não tem configuração própria do desafio.
 */
export const verificacaoVitrineSchema = z.object({
  provedor: z.literal('turnstile'),
  chaveSite: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/),
});
export type VerificacaoVitrine = z.infer<typeof verificacaoVitrineSchema>;

/**
 * Formas de pagamento que a loja aceita agora (etapa 5, fatia 4b): `GET /vitrine/pagamento`, lida
 * só pela página de checkout, sem cache. Lista vazia: a loja não tem integração de pagamento ativa.
 */
export const pagamentoVitrineRespostaSchema = z.object({
  metodos: z.array(metodoPagamentoSchema),
  /** Desafio que o checkout exige; null: nenhum. Padrão null: API anterior à fatia 7, no deploy. */
  verificacao: verificacaoVitrineSchema.nullable().default(null),
});
export type PagamentoVitrineResposta = z.infer<typeof pagamentoVitrineRespostaSchema>;
