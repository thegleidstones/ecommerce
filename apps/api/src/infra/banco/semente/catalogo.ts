import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type pg from 'pg';
import {
  categorias,
  estoqueMovimentacoes,
  estoqueSaldos,
  opcaoValores,
  opcoes,
  produtoCategorias,
  produtos,
  variacaoValores,
  variacoes,
} from '../schema/index.js';
import { executarTransacao } from '../transacao.js';
import { SEMENTE, type ChaveLoja } from './dados.js';

/** Id fixo e reprodutível (formato UUID v4) a partir da loja e de uma chave. */
export function idSemente(loja: ChaveLoja, chave: string): string {
  const h = createHash('sha256').update(`semente:${loja}:${chave}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const MEDIDAS = { pesoG: 400, alturaMm: 50, larguraMm: 250, comprimentoMm: 330 };

interface ProdutoSemente {
  chave: string;
  nome: string;
  marca?: string;
  descricao: string;
  status: 'ativo' | 'rascunho';
  fiscal: { ncm?: string; origem?: string; cfopPadrao?: string; cstCsosn?: string };
  categorias: string[];
  /** Opções usadas (chave da opção -> valores); vazio = variação "Única". */
  grade: Record<string, string[]>;
  precoCentavos: number;
  precoPromocionalCentavos?: number;
  saldo: number;
  sku: string;
}

interface CatalogoSemente {
  opcoes: Record<string, { nome: string; valores: { valor: string; corHex?: string }[] }>;
  categorias: { chave: string; nome: string; pai?: string }[];
  produtos: ProdutoSemente[];
}

/** Catálogo de exemplo: 3 produtos na Aurora (moda) e 2 na Brisa (acessórios). */
export const CATALOGO_SEMENTE: Record<ChaveLoja, CatalogoSemente> = {
  aurora: {
    opcoes: {
      tamanho: { nome: 'Tamanho', valores: [{ valor: 'P' }, { valor: 'M' }, { valor: 'G' }] },
      cor: {
        nome: 'Cor',
        valores: [
          { valor: 'Azul', corHex: '#2f5fb3' },
          { valor: 'Preto', corHex: '#111111' },
        ],
      },
    },
    categorias: [
      { chave: 'roupas', nome: 'Roupas' },
      { chave: 'vestidos', nome: 'Vestidos', pai: 'roupas' },
      { chave: 'calcas', nome: 'Calças', pai: 'roupas' },
    ],
    produtos: [
      {
        chave: 'vestido',
        nome: 'Vestido Midi Floral',
        marca: 'Aurora',
        descricao: 'Vestido midi em viscose estampada, com alças reguláveis.',
        status: 'ativo',
        fiscal: { ncm: '62044200', origem: '0', cfopPadrao: '5102', cstCsosn: '102' },
        categorias: ['roupas', 'vestidos'],
        grade: { tamanho: ['P', 'M', 'G'], cor: ['Azul', 'Preto'] },
        precoCentavos: 18990,
        saldo: 5,
        sku: 'AUR-VEST',
      },
      {
        chave: 'calca',
        nome: 'Calça Jeans Reta',
        marca: 'Aurora',
        descricao: 'Calça jeans de cintura alta e modelagem reta.',
        status: 'ativo',
        // Sem CFOP e CST: aparece com pendências fiscais.
        fiscal: { ncm: '62046200', origem: '0' },
        categorias: ['roupas', 'calcas'],
        grade: { tamanho: ['P', 'M', 'G'] },
        precoCentavos: 15990,
        precoPromocionalCentavos: 13990,
        saldo: 3,
        sku: 'AUR-CALC',
      },
      {
        chave: 'blusa',
        nome: 'Blusa de Linho',
        descricao: 'Blusa de linho com botões de madrepérola.',
        status: 'rascunho',
        fiscal: {},
        categorias: ['roupas'],
        grade: {},
        precoCentavos: 9990,
        saldo: 0,
        sku: 'AUR-BLUS',
      },
    ],
  },
  brisa: {
    opcoes: {
      cor: {
        nome: 'Cor',
        valores: [
          { valor: 'Dourado', corHex: '#c9a227' },
          { valor: 'Prateado', corHex: '#c0c0c0' },
        ],
      },
    },
    categorias: [
      { chave: 'bijuterias', nome: 'Bijuterias' },
      { chave: 'bolsas', nome: 'Bolsas' },
    ],
    produtos: [
      {
        chave: 'colar',
        nome: 'Colar Ponto de Luz',
        marca: 'Brisa',
        descricao: 'Colar folheado com pingente de zircônia.',
        status: 'ativo',
        fiscal: { ncm: '71171900', origem: '0', cfopPadrao: '5102', cstCsosn: '102' },
        categorias: ['bijuterias'],
        grade: { cor: ['Dourado', 'Prateado'] },
        precoCentavos: 5990,
        saldo: 10,
        sku: 'BRI-COLA',
      },
      {
        chave: 'bolsa',
        nome: 'Bolsa Tiracolo de Couro',
        marca: 'Brisa',
        descricao: 'Bolsa tiracolo de couro legítimo, alça ajustável.',
        status: 'ativo',
        fiscal: { ncm: '42022100', origem: '0', cfopPadrao: '5102', cstCsosn: '102' },
        categorias: ['bolsas'],
        grade: {},
        precoCentavos: 24990,
        saldo: 2,
        sku: 'BRI-BOLS',
      },
    ],
  },
};

function slug(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function siglaValor(valor: string): string {
  return slug(valor).toUpperCase().slice(0, 3);
}

/** Produto cartesiano das listas. */
function combinar(listas: [string, string][][]): [string, string][][] {
  return listas.reduce<[string, string][][]>(
    (acc, lista) => acc.flatMap((combo) => lista.map((item) => [...combo, item])),
    [[]],
  );
}

/**
 * Grava o catálogo de exemplo pelo papel "app", no contexto de cada loja (com RLS). Idempotente:
 * a loja que já tem o primeiro produto da semente é pulada.
 */
export async function semearCatalogo(poolApp: pg.Pool): Promise<void> {
  for (const [chaveLoja, catalogo] of Object.entries(CATALOGO_SEMENTE) as [
    ChaveLoja,
    CatalogoSemente,
  ][]) {
    const tenantId = SEMENTE.lojas[chaveLoja].id;
    const id = (chave: string) => idSemente(chaveLoja, chave);
    await executarTransacao(poolApp, tenantId, async (tx) => {
      const primeiro = catalogo.produtos[0]!;
      const existe = await tx
        .select({ id: produtos.id })
        .from(produtos)
        .where(eq(produtos.id, id(`produto:${primeiro.chave}`)));
      if (existe.length > 0) return;

      for (const [ordem, [chave, opcao]] of Object.entries(catalogo.opcoes).entries()) {
        await tx
          .insert(opcoes)
          .values({ id: id(`opcao:${chave}`), tenantId, nome: opcao.nome, ordem });
        await tx.insert(opcaoValores).values(
          opcao.valores.map((v, i) => ({
            id: id(`valor:${chave}:${v.valor}`),
            tenantId,
            opcaoId: id(`opcao:${chave}`),
            valor: v.valor,
            ordem: i,
            corHex: v.corHex ?? null,
          })),
        );
      }
      for (const [ordem, categoria] of catalogo.categorias.entries()) {
        await tx.insert(categorias).values({
          id: id(`categoria:${categoria.chave}`),
          tenantId,
          nome: categoria.nome,
          slug: slug(categoria.nome),
          categoriaPaiId: categoria.pai ? id(`categoria:${categoria.pai}`) : null,
          ordem,
        });
      }

      for (const p of catalogo.produtos) {
        const produtoId = id(`produto:${p.chave}`);
        await tx.insert(produtos).values({
          id: produtoId,
          tenantId,
          nome: p.nome,
          slug: slug(p.nome),
          descricao: p.descricao,
          marca: p.marca ?? null,
          status: p.status,
          ncm: p.fiscal.ncm ?? null,
          origem: p.fiscal.origem ?? null,
          cfopPadrao: p.fiscal.cfopPadrao ?? null,
          cstCsosn: p.fiscal.cstCsosn ?? null,
        });
        await tx
          .insert(produtoCategorias)
          .values(
            p.categorias.map((c) => ({ tenantId, produtoId, categoriaId: id(`categoria:${c}`) })),
          );

        const combos = combinar(
          Object.entries(p.grade).map(([opcao, valores]) =>
            valores.map((valor): [string, string] => [opcao, valor]),
          ),
        );
        for (const [ordem, combo] of combos.entries()) {
          const valorIds = combo.map(([opcao, valor]) => id(`valor:${opcao}:${valor}`));
          const variacaoId = id(`variacao:${p.chave}:${valorIds.join(',')}`);
          await tx.insert(variacoes).values({
            id: variacaoId,
            tenantId,
            produtoId,
            sku: [p.sku, ...combo.map(([, valor]) => siglaValor(valor))].join('-'),
            precoCentavos: p.precoCentavos,
            precoPromocionalCentavos: p.precoPromocionalCentavos ?? null,
            custoCentavos: Math.round(p.precoCentavos * 0.4),
            gtin: 'SEM GTIN',
            ...MEDIDAS,
            assinatura: [...valorIds].sort().join(','),
            ordem,
          });
          if (combo.length > 0) {
            await tx.insert(variacaoValores).values(
              combo.map(([opcao, valor]) => ({
                tenantId,
                variacaoId,
                opcaoId: id(`opcao:${opcao}`),
                opcaoValorId: id(`valor:${opcao}:${valor}`),
              })),
            );
          }
          await tx.insert(estoqueSaldos).values({ tenantId, variacaoId, disponivel: p.saldo });
          if (p.saldo > 0) {
            await tx.insert(estoqueMovimentacoes).values({
              tenantId,
              variacaoId,
              tipo: 'entrada',
              quantidade: p.saldo,
              saldoApos: p.saldo,
              origem: 'cadastro',
              motivo: 'semente',
              atorTipo: 'sistema',
            });
          }
        }
      }
    });
  }
}
