import { describe, expect, it } from 'vitest';
import { formatarCentavos, precoExibido } from './formatos.js';
import { srcsetDasVersoes, versaoPadrao } from './imagem.js';

const espaco = /\s/g;

describe('formatos', () => {
  it('formata centavos em reais', () => {
    expect(formatarCentavos(123456).replace(espaco, ' ')).toBe('R$ 1.234,56');
    expect(formatarCentavos(0).replace(espaco, ' ')).toBe('R$ 0,00');
  });

  it('mostra "de ... por" só com promoção menor que o preço', () => {
    expect(precoExibido(10000, 7990)).toEqual({ atualCentavos: 7990, cheioCentavos: 10000 });
    expect(precoExibido(10000, null)).toEqual({ atualCentavos: 10000, cheioCentavos: null });
    expect(precoExibido(10000, 10000)).toEqual({ atualCentavos: 10000, cheioCentavos: null });
    expect(precoExibido(10000, 12000)).toEqual({ atualCentavos: 10000, cheioCentavos: null });
  });
});

describe('imagem', () => {
  const versoes = [
    { largura: 320, url: 'https://img.teste/a-320.webp' },
    { largura: 800, url: 'https://img.teste/a-800.webp' },
    { largura: 1600, url: 'https://img.teste/a-1600.webp' },
  ];

  it('monta o srcset com as larguras geradas', () => {
    expect(srcsetDasVersoes(versoes)).toBe(
      'https://img.teste/a-320.webp 320w, https://img.teste/a-800.webp 800w, https://img.teste/a-1600.webp 1600w',
    );
  });

  it('usa a versão de 800 px como reserva, ou a maior que houver', () => {
    expect(versaoPadrao(versoes)?.largura).toBe(800);
    expect(versaoPadrao(versoes.slice(0, 1))?.largura).toBe(320);
    expect(versaoPadrao([])).toBeNull();
  });
});
