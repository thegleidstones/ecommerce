import { temaSchema, type Tema } from '@ecommerce/contratos';
import type pg from 'pg';
import { temasLoja, temasLojaVersoes } from '../schema/index.js';
import { executarTransacao } from '../transacao.js';
import { SEMENTE, type ChaveLoja } from './dados.js';

/** Tema publicado (versão 1) de cada loja de exemplo. Sem logo nem banners: o envio vem na 4c. */
const TEMAS_SEMENTE: Record<ChaveLoja, Tema> = {
  aurora: {
    esquema: 1,
    cores: {
      fundo: '#fffaf5',
      texto: '#2b1d14',
      primaria: '#b4532a',
      textoSobrePrimaria: '#ffffff',
    },
    fonteTitulos: 'playfair',
    fonteTexto: 'inter',
    raioBorda: 'suave',
    logoImagemId: null,
    cabecalho: 'centralizado',
    rodape: 'colunas',
    banners: [],
  },
  brisa: {
    esquema: 1,
    cores: {
      fundo: '#f5f9fc',
      texto: '#13293d',
      primaria: '#1d5f8a',
      textoSobrePrimaria: '#ffffff',
    },
    fonteTitulos: 'montserrat',
    fonteTexto: 'montserrat',
    raioBorda: 'arredondado',
    logoImagemId: null,
    cabecalho: 'classico',
    rodape: 'simples',
    banners: [],
  },
};

/** Grava e publica o tema de exemplo pelo papel "app" (RLS). Idempotente. */
export async function semearTemas(poolApp: pg.Pool): Promise<void> {
  for (const [chaveLoja, valor] of Object.entries(TEMAS_SEMENTE) as [ChaveLoja, Tema][]) {
    const tenantId = SEMENTE.lojas[chaveLoja].id;
    const tema = temaSchema.parse(valor);
    await executarTransacao(poolApp, tenantId, async (tx) => {
      const criado = await tx
        .insert(temasLoja)
        .values({
          tenantId,
          rascunho: tema,
          revisao: 1,
          publicado: tema,
          versao: 1,
          revisaoPublicada: 1,
          publicadoEm: new Date(),
        })
        .onConflictDoNothing()
        .returning({ tenantId: temasLoja.tenantId });
      if (criado.length === 0) return;
      await tx.insert(temasLojaVersoes).values({ tenantId, versao: 1, tema });
    });
  }
}
