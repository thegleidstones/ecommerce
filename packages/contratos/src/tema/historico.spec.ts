import { describe, expect, it } from 'vitest';
import {
  listarVersoesTemaConsultaSchema,
  removerImagens,
  restaurarVersaoTemaEntradaSchema,
  TEMA_PADRAO,
  versaoTemaParametroSchema,
  type BannerTema,
  type Tema,
} from './tema.js';

const LOGO = '11111111-1111-4111-8111-111111111111';
const B1 = '22222222-2222-4222-8222-222222222222';
const B2 = '33333333-3333-4333-8333-333333333333';

function banner(imagemId: string): BannerTema {
  return { imagemId, titulo: null, subtitulo: null, textoAlternativo: null, link: null };
}

const TEMA: Tema = { ...TEMA_PADRAO, logoImagemId: LOGO, banners: [banner(B1), banner(B2)] };

describe('histórico do tema: removerImagens', () => {
  it('nada sai quando todas estão disponíveis', () => {
    const r = removerImagens(TEMA, new Set([LOGO, B1, B2]));
    expect(r.tema).toEqual(TEMA);
    expect(r.removidas).toEqual({ logo: false, banners: 0 });
  });

  it('logo indisponível vira null', () => {
    const r = removerImagens(TEMA, new Set([B1, B2]));
    expect(r.tema.logoImagemId).toBeNull();
    expect(r.tema.banners).toEqual(TEMA.banners);
    expect(r.removidas).toEqual({ logo: true, banners: 0 });
  });

  it('banner indisponível sai, mantendo a ordem dos outros', () => {
    const r = removerImagens(TEMA, new Set([LOGO, B2]));
    expect(r.tema.banners).toEqual([banner(B2)]);
    expect(r.removidas).toEqual({ logo: false, banners: 1 });
  });

  it('todas indisponíveis', () => {
    const r = removerImagens(TEMA, new Set());
    expect(r.tema).toEqual({ ...TEMA, logoImagemId: null, banners: [] });
    expect(r.removidas).toEqual({ logo: true, banners: 2 });
  });

  it('tema sem imagens não muda e não altera o original', () => {
    const r = removerImagens(TEMA_PADRAO, new Set());
    expect(r.tema).toEqual(TEMA_PADRAO);
    expect(r.removidas).toEqual({ logo: false, banners: 0 });
    removerImagens(TEMA, new Set());
    expect(TEMA.banners).toHaveLength(2);
  });
});

describe('histórico do tema: schemas', () => {
  it('paginação com padrão de 20 por página', () => {
    expect(listarVersoesTemaConsultaSchema.parse({})).toEqual({ pagina: 1, porPagina: 20 });
    expect(listarVersoesTemaConsultaSchema.safeParse({ porPagina: '101' }).success).toBe(false);
  });

  it(':versao só aceita inteiro positivo dentro do integer do Postgres', () => {
    expect(versaoTemaParametroSchema.parse('7')).toBe(7);
    for (const invalido of ['0', '-1', '1.5', 'abc', '', '01', '1e3', '2147483648', ' 3']) {
      expect(versaoTemaParametroSchema.safeParse(invalido).success, invalido).toBe(false);
    }
  });

  it('restaurar exige a revisão e recusa campos a mais', () => {
    expect(restaurarVersaoTemaEntradaSchema.parse({ revisao: 0 })).toEqual({ revisao: 0 });
    expect(restaurarVersaoTemaEntradaSchema.safeParse({}).success).toBe(false);
    expect(restaurarVersaoTemaEntradaSchema.safeParse({ revisao: 1, tema: {} }).success).toBe(
      false,
    );
  });
});
