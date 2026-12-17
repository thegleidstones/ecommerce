import { cssDoTema } from '@ecommerce/contratos';
import '@ecommerce/ui/estilos.css';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { obterLoja } from '../lib/api-vitrine';
import { classesFontes } from './fontes';
import './globais.css';

export async function generateMetadata(): Promise<Metadata> {
  const contexto = await obterLoja();
  if (!contexto) return { title: 'Loja não encontrada', robots: { index: false } };
  return { title: { default: contexto.loja.nome, template: `%s | ${contexto.loja.nome}` } };
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

/**
 * Raiz comum: só o documento e as variáveis do tema. O cabeçalho, o rodapé e o restante do tema
 * ficam no grupo (vitrine); o checkout (grupo (checkout)) tem layout mínimo.
 */
export default async function LayoutRaiz({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const contexto = await obterLoja();

  return (
    <html lang="pt-BR" className={classesFontes}>
      <head>
        {contexto ? (
          // Só variáveis geradas de valores validados (cores #rrggbb e listas fechadas):
          // cssDoTema revalida e não há como fechar o bloco nem injetar regra.
          <style
            nonce={nonce}
            dangerouslySetInnerHTML={{ __html: cssDoTema(contexto.loja.tema) }}
          />
        ) : null}
      </head>
      <body>
        <a className="pular-para-conteudo" href="#conteudo">
          Pular para o conteúdo
        </a>
        {children}
      </body>
    </html>
  );
}
