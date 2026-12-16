'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { ProvedorSessao, useSessao } from '../lib/sessao';
import { ROTULO_PAPEL } from '../lib/textos';
import { Carregando } from './aviso';
import { Botao } from './botao';

const ITENS_MENU = [
  { href: '/produtos', rotulo: 'Produtos' },
  { href: '/categorias', rotulo: 'Categorias' },
  { href: '/opcoes', rotulo: 'Opções' },
  { href: '/estoque', rotulo: 'Estoque' },
] as const;

function Topo() {
  const sessao = useSessao();
  const caminho = usePathname();
  return (
    <header className="topo">
      <div className="topo-linha">
        <p className="topo-loja" title={sessao.loja.nome}>
          {sessao.loja.nome} <span className="etiqueta">{ROTULO_PAPEL[sessao.loja.papel]}</span>
        </p>
        <div className="topo-acoes">
          {sessao.lojas.length > 1 ? (
            <Botao variante="discreto" onClick={sessao.trocarLoja}>
              Trocar loja
            </Botao>
          ) : null}
          <Botao variante="discreto" onClick={() => void sessao.sair()}>
            Sair
          </Botao>
        </div>
      </div>
      <nav className="navegacao" aria-label="Principal">
        <ul>
          {ITENS_MENU.map((item) => {
            const atual = caminho === item.href || caminho.startsWith(`${item.href}/`);
            return (
              <li key={item.href}>
                <Link href={item.href} aria-current={atual ? 'page' : undefined}>
                  {item.rotulo}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </header>
  );
}

/** Moldura das telas autenticadas: sessão, loja escolhida, topo e navegação. */
export function Moldura({ children }: { children: ReactNode }) {
  return (
    <ProvedorSessao
      carregando={
        <main className="conteudo-estreito">
          <Carregando texto="Abrindo o painel…" />
        </main>
      }
    >
      <a href="#conteudo" className="pular-conteudo">
        Pular para o conteúdo
      </a>
      <Topo />
      <main id="conteudo" className="conteudo">
        {children}
      </main>
    </ProvedorSessao>
  );
}
