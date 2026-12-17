import { z } from 'zod';
import { listaPaginadaSchema, paginacaoConsultaSchema, slugSchema } from '../catalogo/comum.js';
import { versaoImagemSchema } from '../catalogo/imagens.js';

/*
 * Tema da loja, fase 1 (ARQUITETURA 8.9, plano da etapa 4, fatia 3). O tema é só DADO validado:
 * nenhum CSS, HTML ou JS livre. A loja transforma os valores em variáveis CSS com cssDoTema().
 * O painel (tela Aparência, etapa 4c) usa o mesmo schema e as mesmas funções de contraste.
 */

/** Versão do formato do JSON guardado em temas_loja (rascunho, publicado e histórico). */
export const ESQUEMA_TEMA = 1;

/** Cor em hexadecimal de 6 dígitos, sempre minúscula (#1a2b3c). */
export const corHexSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, { message: 'Use uma cor no formato #rrggbb.' });

/** Fontes servidas pela própria loja (CSP sem terceiros). Lista fechada. */
export const FONTES_TEMA = [
  'sistema',
  'inter',
  'montserrat',
  'poppins',
  'lora',
  'playfair',
] as const;
export const fonteTemaSchema = z.enum(FONTES_TEMA);
export type FonteTema = z.infer<typeof fonteTemaSchema>;

export const RAIOS_BORDA_TEMA = ['reto', 'suave', 'arredondado'] as const;
export const raioBordaTemaSchema = z.enum(RAIOS_BORDA_TEMA);
export type RaioBordaTema = z.infer<typeof raioBordaTemaSchema>;

export const MODELOS_CABECALHO = ['classico', 'centralizado', 'minimo'] as const;
export const modeloCabecalhoSchema = z.enum(MODELOS_CABECALHO);
export const MODELOS_RODAPE = ['simples', 'colunas', 'minimo'] as const;
export const modeloRodapeSchema = z.enum(MODELOS_RODAPE);

/** Contraste mínimo do texto sobre o fundo (WCAG AA para texto comum). */
export const CONTRASTE_MINIMO = 4.5;
export const MAXIMO_BANNERS = 5;

/** Luminância relativa (WCAG 2.x) de uma cor #rrggbb já validada. */
export function luminanciaRelativa(hex: string): number {
  const canal = (inicio: number) => {
    const c = parseInt(hex.slice(inicio, inicio + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * canal(1) + 0.7152 * canal(3) + 0.0722 * canal(5);
}

/** Razão de contraste entre duas cores (de 1 a 21). */
export function razaoContraste(corA: string, corB: string): number {
  const [clara, escura] = [luminanciaRelativa(corA), luminanciaRelativa(corB)].sort(
    (x, y) => y - x,
  ) as [number, number];
  return (clara + 0.05) / (escura + 0.05);
}

/** Contraste mínimo de elementos que não são texto comum, como links e bordas (WCAG 1.4.11). */
export const CONTRASTE_MINIMO_DESTAQUE = 3;

/** Pares (primeiro plano, fundo) que precisam de contraste mínimo. */
export const PARES_CONTRASTE = [
  { texto: 'texto', fundo: 'fundo', minimo: CONTRASTE_MINIMO },
  { texto: 'textoSobrePrimaria', fundo: 'primaria', minimo: CONTRASTE_MINIMO },
  // A primária também aparece direto sobre o fundo (links e destaques).
  { texto: 'primaria', fundo: 'fundo', minimo: CONTRASTE_MINIMO_DESTAQUE },
] as const;

export const coresTemaSchema = z
  .strictObject({
    /** Fundo das páginas. */
    fundo: corHexSchema,
    /** Texto comum sobre o fundo. */
    texto: corHexSchema,
    /** Botões, links e destaques. */
    primaria: corHexSchema,
    /** Texto dos botões (sobre a primária). */
    textoSobrePrimaria: corHexSchema,
  })
  .superRefine((cores, ctx) => {
    for (const par of PARES_CONTRASTE) {
      const razao = razaoContraste(cores[par.texto], cores[par.fundo]);
      if (razao < par.minimo) {
        ctx.addIssue({
          code: 'custom',
          path: [par.texto],
          message: `Contraste insuficiente (${razao.toFixed(2)}:1, mínimo ${par.minimo}:1).`,
        });
      }
    }
  });
export type CoresTema = z.infer<typeof coresTemaSchema>;

/**
 * Texto simples de uma linha. Recusa controles (Cc), formatação invisível como bidi e largura
 * zero (Cf) e os separadores de linha e parágrafo (Zl, Zp). O React escapa o resto.
 */
function textoCurto(maximo: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maximo)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, {
      message: 'Use texto simples, sem quebras de linha nem caracteres invisíveis.',
    });
}

/** Link interno da loja: nunca URL livre (sem javascript:, sem domínio de fora). */
export const linkInternoTemaSchema = z.discriminatedUnion('tipo', [
  z.strictObject({ tipo: z.literal('inicio') }),
  z.strictObject({ tipo: z.literal('categoria'), slug: slugSchema }),
  z.strictObject({ tipo: z.literal('produto'), slug: slugSchema }),
]);
export type LinkInternoTema = z.infer<typeof linkInternoTemaSchema>;

/** Caminho na loja (rotas de apps/loja). O slug já foi validado: só [a-z0-9-]. */
export function caminhoDoLink(link: LinkInternoTema): string {
  switch (link.tipo) {
    case 'inicio':
      return '/';
    case 'categoria':
      return `/c/${link.slug}`;
    case 'produto':
      return `/p/${link.slug}`;
  }
}

export const bannerTemaSchema = z.strictObject({
  /** Imagem da loja (imagens_loja), da mesma loja; precisa estar pronta para publicar. */
  imagemId: z.uuid(),
  titulo: textoCurto(80).nullable(),
  subtitulo: textoCurto(160).nullable(),
  /** Também é o texto alternativo da imagem quando não há título. */
  textoAlternativo: textoCurto(200).nullable(),
  link: linkInternoTemaSchema.nullable(),
});
export type BannerTema = z.infer<typeof bannerTemaSchema>;

/** O tema como é gravado (rascunho, publicado e histórico) e enviado pelo painel. */
export const temaSchema = z.strictObject({
  esquema: z.literal(ESQUEMA_TEMA),
  cores: coresTemaSchema,
  fonteTitulos: fonteTemaSchema,
  fonteTexto: fonteTemaSchema,
  raioBorda: raioBordaTemaSchema,
  /** Imagem da loja (imagens_loja). Sem logo, a loja mostra o nome. */
  logoImagemId: z.uuid().nullable(),
  cabecalho: modeloCabecalhoSchema,
  rodape: modeloRodapeSchema,
  banners: z.array(bannerTemaSchema).max(MAXIMO_BANNERS),
});
export type Tema = z.infer<typeof temaSchema>;

/** Tema de quem ainda não salvou nada (e de quando o publicado não passa mais na validação). */
export const TEMA_PADRAO: Tema = {
  esquema: ESQUEMA_TEMA,
  cores: { fundo: '#ffffff', texto: '#1f2328', primaria: '#1f2328', textoSobrePrimaria: '#ffffff' },
  fonteTitulos: 'sistema',
  fonteTexto: 'sistema',
  raioBorda: 'suave',
  logoImagemId: null,
  cabecalho: 'classico',
  rodape: 'simples',
  banners: [],
};

/** Ids de imagem que o tema referencia (logo e banners), sem repetição. */
export function imagensDoTema(tema: Tema): string[] {
  const ids = [tema.logoImagemId, ...tema.banners.map((b) => b.imagemId)];
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

/** Imagens que saíram do tema por não estarem mais disponíveis. */
export const imagensRemovidasTemaSchema = z.object({
  logo: z.boolean(),
  banners: z.int().min(0),
});
export type ImagensRemovidasTema = z.infer<typeof imagensRemovidasTemaSchema>;

/**
 * Tira do tema as imagens fora de `idsDisponiveis` (excluídas ou inexistentes): o logo vira null e o
 * banner sai. Usado ao restaurar uma versão antiga do histórico.
 */
export function removerImagens(
  tema: Tema,
  idsDisponiveis: ReadonlySet<string>,
): { tema: Tema; removidas: ImagensRemovidasTema } {
  const tirarLogo = tema.logoImagemId !== null && !idsDisponiveis.has(tema.logoImagemId);
  const banners = tema.banners.filter((b) => idsDisponiveis.has(b.imagemId));
  return {
    tema: { ...tema, logoImagemId: tirarLogo ? null : tema.logoImagemId, banners },
    removidas: { logo: tirarLogo, banners: tema.banners.length - banners.length },
  };
}

// ------------------------------------------------------------------- variáveis CSS

/** Nomes estáveis das variáveis (packages/ui usa os mesmos). */
export const VARIAVEIS_TEMA = {
  fundo: '--loja-cor-fundo',
  texto: '--loja-cor-texto',
  primaria: '--loja-cor-primaria',
  textoSobrePrimaria: '--loja-cor-texto-sobre-primaria',
  fonteTitulos: '--loja-fonte-titulos',
  fonteTexto: '--loja-fonte-texto',
  raioBorda: '--loja-raio-borda',
} as const;

/**
 * Variável com a família de cada fonte nomeada. A loja serve os arquivos (next/font, que gera um
 * nome de família próprio) e define estas variáveis; quem não define cai no nome comum da fonte.
 */
export const VARIAVEIS_FONTE: Readonly<Record<Exclude<FonteTema, 'sistema'>, string>> = {
  inter: '--loja-familia-inter',
  montserrat: '--loja-familia-montserrat',
  poppins: '--loja-familia-poppins',
  lora: '--loja-familia-lora',
  playfair: '--loja-familia-playfair',
};

/** Pilha de fontes de cada opção. As fontes nomeadas são servidas pela própria loja. */
export const PILHAS_FONTE: Readonly<Record<FonteTema, string>> = {
  sistema: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  inter: `var(${VARIAVEIS_FONTE.inter}, "Inter"), system-ui, sans-serif`,
  montserrat: `var(${VARIAVEIS_FONTE.montserrat}, "Montserrat"), system-ui, sans-serif`,
  poppins: `var(${VARIAVEIS_FONTE.poppins}, "Poppins"), system-ui, sans-serif`,
  lora: `var(${VARIAVEIS_FONTE.lora}, "Lora"), Georgia, serif`,
  playfair: `var(${VARIAVEIS_FONTE.playfair}, "Playfair Display"), Georgia, serif`,
};

export const RAIOS_BORDA_PX: Readonly<Record<RaioBordaTema, number>> = {
  reto: 0,
  suave: 6,
  arredondado: 16,
};

/** Recorte do tema que vira CSS. Serve tanto para o Tema (painel) quanto para o TemaVitrine (loja). */
export const estiloTemaSchema = z.strictObject({
  cores: coresTemaSchema,
  fonteTitulos: fonteTemaSchema,
  fonteTexto: fonteTemaSchema,
  raioBorda: raioBordaTemaSchema,
});
export type EstiloTema = z.infer<typeof estiloTemaSchema>;

/**
 * Variáveis CSS do tema. Revalida o recorte antes (lança se inválido): só valores de listas
 * fechadas e cores #rrggbb chegam ao CSS, então não há como injetar regra nem fechar o bloco.
 */
export function variaveisCssDoTema(tema: EstiloTema): Record<string, string> {
  const t = estiloTemaSchema.parse({
    cores: tema.cores,
    fonteTitulos: tema.fonteTitulos,
    fonteTexto: tema.fonteTexto,
    raioBorda: tema.raioBorda,
  });
  return {
    [VARIAVEIS_TEMA.fundo]: t.cores.fundo,
    [VARIAVEIS_TEMA.texto]: t.cores.texto,
    [VARIAVEIS_TEMA.primaria]: t.cores.primaria,
    [VARIAVEIS_TEMA.textoSobrePrimaria]: t.cores.textoSobrePrimaria,
    [VARIAVEIS_TEMA.fonteTitulos]: PILHAS_FONTE[t.fonteTitulos],
    [VARIAVEIS_TEMA.fonteTexto]: PILHAS_FONTE[t.fonteTexto],
    [VARIAVEIS_TEMA.raioBorda]: `${RAIOS_BORDA_PX[t.raioBorda]}px`,
  };
}

/** Bloco `:root { ... }` pronto para um <style> com nonce, gerado no servidor da loja. */
export function cssDoTema(tema: EstiloTema): string {
  const linhas = Object.entries(variaveisCssDoTema(tema)).map(
    ([nome, valor]) => `  ${nome}: ${valor};`,
  );
  return `:root {\n${linhas.join('\n')}\n}`;
}

// ------------------------------------------------------------------- painel

/** GET /painel/tema e respostas de salvar e publicar. */
export const temaPainelRespostaSchema = z.object({
  rascunho: temaSchema,
  /** Muda a cada rascunho salvo; vai de volta em salvar e publicar (409 se outro salvou antes). */
  revisao: z.int().min(0),
  publicado: temaSchema.nullable(),
  /** Versão publicada (0 = nunca publicado). */
  versao: z.int().min(0),
  publicadoEm: z.iso.datetime().nullable(),
  /** O rascunho tem mudanças que ainda não foram publicadas. */
  alteracoesPendentes: z.boolean(),
});
export type TemaPainelResposta = z.infer<typeof temaPainelRespostaSchema>;

/** PUT /painel/tema/rascunho */
export const salvarRascunhoTemaEntradaSchema = z.strictObject({
  tema: temaSchema,
  /** A revisão lida (0 se a loja nunca salvou). */
  revisao: z.int().min(0),
});
export type SalvarRascunhoTemaEntrada = z.infer<typeof salvarRascunhoTemaEntradaSchema>;

/** POST /painel/tema/publicar: publica o rascunho na revisão que a pessoa viu. */
export const publicarTemaEntradaSchema = z.strictObject({
  revisao: z.int().min(1),
});
export type PublicarTemaEntrada = z.infer<typeof publicarTemaEntradaSchema>;

// ------------------------------------------------------------------- histórico (4c, fatia 3)

/** Uma publicação do histórico (temas_loja_versoes), sem o conteúdo. */
export const versaoTemaResumoSchema = z.object({
  versao: z.int().min(1),
  publicadoEm: z.iso.datetime(),
  /** É a versão publicada agora. */
  atual: z.boolean(),
  /** Imagens que a versão cita e que foram excluídas: saem se ela for restaurada. */
  imagensIndisponiveis: z.int().min(0),
  /** O JSON gravado passa no temaSchema atual (senão não pode ser lido nem restaurado). */
  valida: z.boolean(),
});
export type VersaoTemaResumo = z.infer<typeof versaoTemaResumoSchema>;

/** GET /painel/tema/versoes: da mais nova para a mais antiga. */
export const listarVersoesTemaConsultaSchema = paginacaoConsultaSchema;
export type ListarVersoesTemaConsulta = z.infer<typeof listarVersoesTemaConsultaSchema>;

export const listaVersoesTemaRespostaSchema = listaPaginadaSchema(versaoTemaResumoSchema);
export type ListaVersoesTemaResposta = z.infer<typeof listaVersoesTemaRespostaSchema>;

/** `:versao` nas rotas do histórico: inteiro positivo dentro do `integer` do Postgres. */
export const versaoTemaParametroSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/, { message: 'Versão inválida.' })
  .transform(Number)
  .pipe(z.int().min(1).max(2_147_483_647));

/** GET /painel/tema/versoes/:versao: o resumo e o tema, para pré-visualizar. */
export const versaoTemaRespostaSchema = versaoTemaResumoSchema.extend({ tema: temaSchema });
export type VersaoTemaResposta = z.infer<typeof versaoTemaRespostaSchema>;

/**
 * POST /painel/tema/versoes/:versao/restaurar: copia a versão para o rascunho (nova revisão). A
 * vitrine só muda quando o rascunho for publicado.
 */
export const restaurarVersaoTemaEntradaSchema = z.strictObject({
  /** A revisão do rascunho que a pessoa viu (409 se outra pessoa salvou antes). */
  revisao: z.int().min(0),
});
export type RestaurarVersaoTemaEntrada = z.infer<typeof restaurarVersaoTemaEntradaSchema>;

export const restaurarVersaoTemaRespostaSchema = temaPainelRespostaSchema.extend({
  imagensRemovidas: imagensRemovidasTemaSchema,
});
export type RestaurarVersaoTemaResposta = z.infer<typeof restaurarVersaoTemaRespostaSchema>;

// ------------------------------------------------------------------- vitrine

/** Imagem do tema na vitrine: só as versões prontas (srcset). */
export const imagemTemaVitrineSchema = z.object({
  versoes: z.array(versaoImagemSchema).min(1),
});
export type ImagemTemaVitrine = z.infer<typeof imagemTemaVitrineSchema>;

export const bannerTemaVitrineSchema = bannerTemaSchema
  .pick({ titulo: true, subtitulo: true, textoAlternativo: true, link: true })
  .extend({ imagem: imagemTemaVitrineSchema });
export type BannerTemaVitrine = z.infer<typeof bannerTemaVitrineSchema>;

/**
 * Tema publicado como a vitrine recebe: ids de imagem trocados pelas versões públicas. Banner cuja
 * imagem não está mais pronta some; logo nessa situação vira null.
 */
export const temaVitrineSchema = z
  // Resposta: campos a mais são descartados (z.object), não recusados como na entrada.
  .object(temaSchema.shape)
  .pick({
    esquema: true,
    cores: true,
    fonteTitulos: true,
    fonteTexto: true,
    raioBorda: true,
    cabecalho: true,
    rodape: true,
  })
  .extend({
    /** Versão publicada (0 = tema padrão): entra na tag de cache da loja. */
    versao: z.int().min(0),
    logo: imagemTemaVitrineSchema.nullable(),
    banners: z.array(bannerTemaVitrineSchema).max(MAXIMO_BANNERS),
  });
export type TemaVitrine = z.infer<typeof temaVitrineSchema>;
