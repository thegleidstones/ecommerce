import {
  corHexSchema,
  type CoresTema,
  estiloTemaSchema,
  type EstiloTema,
  type ImagemAparenciaResposta,
  imagemAparenciaRespostaSchema,
  type ImagensRemovidasTema,
  listaImagensAparenciaRespostaSchema,
  type ListaVersoesTemaResposta,
  listaVersoesTemaRespostaSchema,
  PARES_CONTRASTE,
  razaoContraste,
  type RestaurarVersaoTemaResposta,
  restaurarVersaoTemaRespostaSchema,
  type SolicitarEnvioImagemAparenciaEntrada,
  solicitarEnvioImagemAparenciaEntradaSchema,
  type StatusImagem,
  type Tema,
  type TemaPainelResposta,
  temaPainelRespostaSchema,
  type VersaoTemaResposta,
  versaoTemaRespostaSchema,
} from '@ecommerce/contratos';
import type { ClienteApi } from './api';
import {
  type CaminhosEnvio,
  type DependenciasEnvio,
  enviarPorCaminhos,
  mensagemDoProblemaDeEnvio,
} from './imagens';

/*
 * Tela Aparência (4c, fatias 4a e 4b): chamadas tipadas às rotas do tema, do histórico e das
 * imagens da aparência e as regras puras que a tela mostra enquanto a pessoa edita (a API confere
 * tudo de novo).
 */

// ------------------------------------------------------------------- chamadas

export function buscarTema(api: ClienteApi): Promise<TemaPainelResposta> {
  return api.requisitar('/painel/tema', temaPainelRespostaSchema);
}

export function salvarRascunho(
  api: ClienteApi,
  tema: Tema,
  revisao: number,
): Promise<TemaPainelResposta> {
  return api.requisitar('/painel/tema/rascunho', temaPainelRespostaSchema, {
    metodo: 'PUT',
    corpo: { tema, revisao },
  });
}

export function publicarTema(api: ClienteApi, revisao: number): Promise<TemaPainelResposta> {
  return api.requisitar('/painel/tema/publicar', temaPainelRespostaSchema, {
    metodo: 'POST',
    corpo: { revisao },
  });
}

/** Publicações por página no histórico da tela. */
export const VERSOES_POR_PAGINA = 10;

/** Histórico de publicações, da mais nova para a mais antiga. */
export function listarVersoesTema(
  api: ClienteApi,
  pagina: number,
): Promise<ListaVersoesTemaResposta> {
  return api.requisitar('/painel/tema/versoes', listaVersoesTemaRespostaSchema, {
    consulta: { pagina, porPagina: VERSOES_POR_PAGINA },
  });
}

export function buscarVersaoTema(api: ClienteApi, versao: number): Promise<VersaoTemaResposta> {
  return api.requisitar(`/painel/tema/versoes/${versao}`, versaoTemaRespostaSchema);
}

/** Copia a versão para o rascunho (a loja só muda ao publicar). */
export function restaurarVersaoTema(
  api: ClienteApi,
  versao: number,
  revisao: number,
): Promise<RestaurarVersaoTemaResposta> {
  return api.requisitar(
    `/painel/tema/versoes/${versao}/restaurar`,
    restaurarVersaoTemaRespostaSchema,
    { metodo: 'POST', corpo: { revisao } },
  );
}

export async function listarImagensAparencia(api: ClienteApi): Promise<ImagemAparenciaResposta[]> {
  const lista = await api.requisitar(
    '/painel/aparencia/imagens',
    listaImagensAparenciaRespostaSchema,
  );
  return lista.itens;
}

export function excluirImagemAparencia(api: ClienteApi, imagemId: string): Promise<void> {
  return api.executar(`/painel/aparencia/imagens/${imagemId}`, { metodo: 'DELETE' });
}

export type DestinoEnvioAparencia = { nova: true } | { substituirImagemId: string };

export function caminhosEnvioAparencia(destino: DestinoEnvioAparencia): CaminhosEnvio {
  return {
    solicitar:
      'substituirImagemId' in destino
        ? `/painel/aparencia/imagens/${destino.substituirImagemId}/substituir`
        : '/painel/aparencia/imagens/envio',
    confirmar: (id) => `/painel/aparencia/imagens/${id}/confirmar`,
  };
}

/** Monta e valida (pelo contrato da aparência) o pedido de envio do arquivo escolhido. */
export function pedidoDeEnvioAparencia(
  arquivo: Pick<File, 'type' | 'size'>,
): { ok: true; entrada: SolicitarEnvioImagemAparenciaEntrada } | { ok: false; mensagem: string } {
  const validado = solicitarEnvioImagemAparenciaEntradaSchema.safeParse({
    tipo: arquivo.type,
    tamanhoBytes: arquivo.size,
  });
  if (validado.success) return { ok: true, entrada: validado.data };
  return { ok: false, mensagem: mensagemDoProblemaDeEnvio(validado.error) };
}

/** Pede a URL assinada, envia o arquivo direto ao armazenamento e confirma. */
export function enviarImagemAparencia(
  deps: DependenciasEnvio,
  destino: DestinoEnvioAparencia,
  arquivo: File,
  entrada: SolicitarEnvioImagemAparenciaEntrada,
  aoProgresso?: (fracao: number) => void,
): Promise<ImagemAparenciaResposta> {
  return enviarPorCaminhos(
    deps,
    caminhosEnvioAparencia(destino),
    imagemAparenciaRespostaSchema,
    arquivo,
    entrada,
    aoProgresso,
  );
}

// ------------------------------------------------------------------- regras da tela

export interface ContrastePar {
  texto: keyof CoresTema;
  fundo: keyof CoresTema;
  minimo: number;
  /** null enquanto alguma das duas cores não for um #rrggbb válido. */
  razao: number | null;
  ok: boolean;
}

/** Razão de contraste de cada par do contrato, para mostrar enquanto a pessoa digita. */
export function problemasContraste(cores: Record<keyof CoresTema, string>): ContrastePar[] {
  return PARES_CONTRASTE.map((par) => {
    const texto = corHexSchema.safeParse(cores[par.texto]);
    const fundo = corHexSchema.safeParse(cores[par.fundo]);
    const razao = texto.success && fundo.success ? razaoContraste(texto.data, fundo.data) : null;
    return {
      texto: par.texto,
      fundo: par.fundo,
      minimo: par.minimo,
      razao,
      ok: razao !== null && razao >= par.minimo,
    };
  });
}

/** O recorte de estilo do tema, se válido (senão a prévia mantém o último válido). */
export function estiloValido(tema: unknown): EstiloTema | null {
  if (typeof tema !== 'object' || tema === null) return null;
  const { cores, fonteTitulos, fonteTexto, raioBorda } = tema as Record<string, unknown>;
  const validado = estiloTemaSchema.safeParse({ cores, fonteTitulos, fonteTexto, raioBorda });
  return validado.success ? validado.data : null;
}

function citaImagem(tema: Pick<Tema, 'logoImagemId' | 'banners'> | null, id: string): boolean {
  if (!tema) return false;
  return tema.logoImagemId === id || tema.banners.some((b) => b.imagemId === id);
}

export interface UsoDaImagem {
  /** No formulário (ainda não salvo). */
  emEdicao: boolean;
  /** No rascunho salvo: a API recusa a exclusão (409). */
  rascunho: boolean;
  /** No tema publicado: a API recusa exclusão e troca do arquivo (409). */
  publicado: boolean;
}

/** Onde a imagem é usada, para explicar antes a exclusão ou a troca que a API recusaria. */
export function imagemEmUso(
  id: string,
  temas: {
    emEdicao: Pick<Tema, 'logoImagemId' | 'banners'>;
    rascunho: Pick<Tema, 'logoImagemId' | 'banners'>;
    publicado: Pick<Tema, 'logoImagemId' | 'banners'> | null;
  },
): UsoDaImagem {
  return {
    emEdicao: citaImagem(temas.emEdicao, id),
    rascunho: citaImagem(temas.rascunho, id),
    publicado: citaImagem(temas.publicado, id),
  };
}

export interface PendenciaImagem {
  imagemId: string;
  /** "logo" ou "banner N" (de 1 em diante). */
  onde: 'logo' | { banner: number };
  situacao: Exclude<StatusImagem, 'pronta'> | 'ausente';
}

/** Imagens do tema que impedem a publicação (a API recusa com 422): ausentes ou não prontas. */
export function pendenciasDoTema(
  tema: Pick<Tema, 'logoImagemId' | 'banners'>,
  imagens: readonly Pick<ImagemAparenciaResposta, 'id' | 'status' | 'versoes'>[],
): PendenciaImagem[] {
  const porId = new Map(imagens.map((i) => [i.id, i]));
  const situacao = (id: string): PendenciaImagem['situacao'] | null => {
    const imagem = porId.get(id);
    if (!imagem) return 'ausente';
    if (imagem.status !== 'pronta') return imagem.status;
    return imagem.versoes.length === 0 ? 'processando' : null;
  };
  const pendencias: PendenciaImagem[] = [];
  if (tema.logoImagemId) {
    const s = situacao(tema.logoImagemId);
    if (s) pendencias.push({ imagemId: tema.logoImagemId, onde: 'logo', situacao: s });
  }
  tema.banners.forEach((banner, i) => {
    const s = situacao(banner.imagemId);
    if (s) pendencias.push({ imagemId: banner.imagemId, onde: { banner: i + 1 }, situacao: s });
  });
  return pendencias;
}

/** JSON com as chaves em ordem: compara temas sem depender da ordem dos campos. */
function canonico(valor: unknown): string {
  return JSON.stringify(valor, (_chave, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}

export function mesmoTema(a: unknown, b: unknown): boolean {
  return canonico(a) === canonico(b);
}

/** O que saiu do tema restaurado porque as imagens foram excluídas (null se nada saiu). */
export function textoImagensRemovidas({ logo, banners }: ImagensRemovidasTema): string | null {
  const partes: string[] = [];
  if (logo) partes.push('O logo');
  if (banners > 0) partes.push(banners === 1 ? '1 banner' : `${banners} banners`);
  if (partes.length === 0) return null;
  const umSo = (logo ? 1 : 0) + banners === 1;
  const motivo = umSo
    ? 'saiu porque a imagem foi excluída'
    : 'saíram porque as imagens foram excluídas';
  return `${partes.join(' e ')} ${motivo}.`;
}

/** Pergunta antes de restaurar: o que está em edição ou no rascunho não publicado é substituído. */
export function textoConfirmarRestaurar(
  versao: number,
  alterado: boolean,
  alteracoesPendentes: boolean,
): string {
  return [
    `Copiar a versão ${versao} para o rascunho?`,
    alterado ? 'As mudanças não salvas nesta tela serão perdidas.' : null,
    alteracoesPendentes ? 'O rascunho salvo e ainda não publicado será substituído.' : null,
    'A loja só muda quando você publicar.',
  ]
    .filter((linha): linha is string => linha !== null)
    .join('\n\n');
}
