import { describe, expect, it } from 'vitest';
import {
  caminhoDoLink,
  cssDoTema,
  imagensDoTema,
  razaoContraste,
  TEMA_PADRAO,
  temaSchema,
  temaVitrineSchema,
  type Tema,
} from './tema.js';

const IMG = '7d3c5a8e-1b2f-4c6d-9e0a-1f2b3c4d5e6f';

function com(parcial: Record<string, unknown>): unknown {
  return { ...TEMA_PADRAO, ...parcial };
}

describe('contrato do tema', () => {
  it('o tema padrão é válido', () => {
    expect(temaSchema.parse(TEMA_PADRAO)).toEqual(TEMA_PADRAO);
  });

  it('razão de contraste segue a WCAG (preto × branco = 21)', () => {
    expect(razaoContraste('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(razaoContraste('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });

  it('recusa texto sem contraste sobre o fundo e sobre a primária', () => {
    const resultado = temaSchema.safeParse(
      com({
        cores: {
          fundo: '#ffffff',
          texto: '#dddddd',
          primaria: '#ffff00',
          textoSobrePrimaria: '#ffffff',
        },
      }),
    );
    expect(resultado.success).toBe(false);
    const caminhos = resultado.error!.issues.map((i) => i.path.join('.'));
    expect(caminhos).toEqual(['cores.texto', 'cores.textoSobrePrimaria', 'cores.primaria']);
  });

  it('primária sobre o fundo pede 3:1 (links), não 4,5:1', () => {
    const cores = { fundo: '#ffffff', texto: '#111111', textoSobrePrimaria: '#000000' };
    // #949494 sobre branco ≈ 3,03:1: passa como destaque, mas não serviria de texto comum.
    expect(temaSchema.safeParse(com({ cores: { ...cores, primaria: '#949494' } })).success).toBe(
      true,
    );
    expect(temaSchema.safeParse(com({ cores: { ...cores, primaria: '#a0a0a0' } })).success).toBe(
      false,
    );
  });

  it('texto recusa separadores de linha, bidi e largura zero', () => {
    const banner = {
      imagemId: IMG,
      titulo: 'ok',
      subtitulo: null,
      textoAlternativo: null,
      link: null,
    };
    for (const titulo of ['a b', 'a b', 'oferta‮', 'a​b', 'a\tb']) {
      expect(temaSchema.safeParse(com({ banners: [{ ...banner, titulo }] })).success, titulo).toBe(
        false,
      );
    }
  });

  it('objetos internos são estritos (chave extra é recusada, não descartada)', () => {
    const banner = {
      imagemId: IMG,
      titulo: null,
      subtitulo: null,
      textoAlternativo: null,
      link: { tipo: 'inicio', url: 'javascript:alert(1)' },
    };
    expect(temaSchema.safeParse(com({ banners: [banner] })).success).toBe(false);
    expect(
      temaSchema.safeParse(com({ banners: [{ ...banner, link: null, estilo: 'x' }] })).success,
    ).toBe(false);
    expect(
      temaSchema.safeParse(com({ cores: { ...TEMA_PADRAO.cores, borda: '#000000' } })).success,
    ).toBe(false);
  });

  it('aceita só cores #rrggbb e normaliza para minúsculas', () => {
    const cores = {
      fundo: '#FFFFFF',
      texto: '#111111',
      primaria: '#1A1A1A',
      textoSobrePrimaria: '#fff',
    };
    expect(temaSchema.safeParse(com({ cores })).success).toBe(false);
    const ok = temaSchema.parse(com({ cores: { ...cores, textoSobrePrimaria: '#FFFFFF' } }));
    expect(ok.cores.primaria).toBe('#1a1a1a');
    for (const ruim of ['red', '#fff;}body{', 'url(x)', 'var(--x)', '#12345g']) {
      expect(temaSchema.safeParse(com({ cores: { ...cores, fundo: ruim } })).success).toBe(false);
    }
  });

  it('fonte, raio e modelos só de listas fechadas; campo desconhecido é recusado', () => {
    expect(temaSchema.safeParse(com({ fonteTexto: 'Comic Sans' })).success).toBe(false);
    expect(temaSchema.safeParse(com({ raioBorda: '3px' })).success).toBe(false);
    expect(temaSchema.safeParse(com({ cabecalho: 'personalizado' })).success).toBe(false);
    expect(temaSchema.safeParse(com({ css: 'body{}' })).success).toBe(false);
    expect(temaSchema.safeParse(com({ esquema: 2 })).success).toBe(false);
  });

  it('banner: link só interno, texto de uma linha e no máximo 5', () => {
    const banner = {
      imagemId: IMG,
      titulo: 'Verão',
      subtitulo: null,
      textoAlternativo: null,
      link: null,
    };
    expect(temaSchema.safeParse(com({ banners: [banner] })).success).toBe(true);
    const comLink = (link: unknown) =>
      temaSchema.safeParse(com({ banners: [{ ...banner, link }] }));
    expect(comLink({ tipo: 'categoria', slug: 'vestidos' }).success).toBe(true);
    expect(comLink({ tipo: 'url', url: 'https://fora.exemplo' }).success).toBe(false);
    expect(comLink({ tipo: 'produto', slug: 'javascript:alert(1)' }).success).toBe(false);
    expect(comLink({ tipo: 'categoria', slug: '../admin' }).success).toBe(false);
    expect(
      temaSchema.safeParse(com({ banners: [{ ...banner, titulo: 'linha\nquebrada' }] })).success,
    ).toBe(false);
    expect(temaSchema.safeParse(com({ banners: new Array(6).fill(banner) })).success).toBe(false);
  });

  it('caminhos dos links internos', () => {
    expect(caminhoDoLink({ tipo: 'inicio' })).toBe('/');
    expect(caminhoDoLink({ tipo: 'categoria', slug: 'saias' })).toBe('/c/saias');
    expect(caminhoDoLink({ tipo: 'produto', slug: 'saia-midi' })).toBe('/p/saia-midi');
  });

  it('imagensDoTema junta logo e banners sem repetir', () => {
    const outro = 'aaaaaaaa-1b2f-4c6d-9e0a-1f2b3c4d5e6f';
    const banner = {
      imagemId: IMG,
      titulo: null,
      subtitulo: null,
      textoAlternativo: null,
      link: null,
    };
    const tema = temaSchema.parse(
      com({ logoImagemId: IMG, banners: [banner, { ...banner, imagemId: outro }] }),
    );
    expect(imagensDoTema(tema)).toEqual([IMG, outro]);
  });

  it('CSS do tema: só variáveis com nomes estáveis e valores validados', () => {
    const css = cssDoTema(TEMA_PADRAO);
    expect(css).toContain('--loja-cor-primaria: #1f2328;');
    expect(css).toContain('--loja-raio-borda: 6px;');
    expect(css.startsWith(':root {')).toBe(true);
    expect(css.match(/[{}]/g)).toEqual(['{', '}']);
    const injetado = {
      ...TEMA_PADRAO,
      cores: { ...TEMA_PADRAO.cores, fundo: '#fff}body{x' },
    } as Tema;
    expect(() => cssDoTema(injetado)).toThrow();
  });

  it('CSS do tema também sai do tema que a vitrine recebe (sem ids de imagem)', () => {
    const daVitrine = temaVitrineSchema.parse({
      ...TEMA_PADRAO,
      versao: 3,
      logo: null,
      banners: [],
    });
    expect(cssDoTema(daVitrine)).toBe(cssDoTema(TEMA_PADRAO));
  });
});
