'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { PermissaoLojista } from '@ecommerce/contratos';
import type { ReactNode } from 'react';
import { ProvedorSessao, type SessaoLojista, useSessao } from '../lib/sessao';
import { ROTULO_PAPEL } from '../lib/textos';
import { Carregando } from './aviso';
import { Botao } from './botao';
import { FaixaAcesso } from './faixa-acesso';

/** Itens do menu. Com `permissao`, só aparece para o papel que a tem (a API confere de novo). */
const ITENS_MENU: readonly { href: string; rotulo: string; permissao?: PermissaoLojista }[] = [
  { href: '/pedidos', rotulo: 'Pedidos', permissao: 'pedidos.ler' },
  { href: '/produtos', rotulo: 'Produtos' },
  { href: '/categorias', rotulo: 'Categorias' },
  { href: '/opcoes', rotulo: 'Opções' },
  { href: '/estoque', rotulo: 'Estoque' },
  { href: '/aparencia', rotulo: 'Aparência', permissao: 'loja.ler' },
  { href: '/loja', rotulo: 'Dados da loja', permissao: 'loja.editar' },
  { href: '/integracoes', rotulo: 'Integrações', permissao: 'integracoes.gerir' },
  { href: '/historico', rotulo: 'Histórico', permissao: 'auditoria.ler' },
];

/** Loja e ações da pessoa. No acesso assistido, a faixa ocupa este lugar. */
function LinhaLojista({ sessao, caminho }: { sessao: SessaoLojista; caminho: string }) {
  return (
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
        <Link
          href="/conta"
          className="botao botao-discreto"
          aria-current={caminho === '/conta' ? 'page' : undefined}
        >
          Minha conta
        </Link>
        <Botao variante="discreto" onClick={() => void sessao.sair()}>
          Sair
        </Botao>
      </div>
    </div>
  );
}

function Topo() {
  const sessao = useSessao();
  const caminho = usePathname();
  return (
    <header className="topo">
      {sessao.tipo === 'equipe' ? (
        <FaixaAcesso loja={sessao.loja} fimEm={sessao.fimEm} />
      ) : (
        <LinhaLojista sessao={sessao} caminho={caminho} />
      )}
      <nav className="navegacao" aria-label="Principal">
        <ul>
          {ITENS_MENU.filter((item) => !item.permissao || sessao.pode(item.permissao)).map(
            (item) => {
              const atual = caminho === item.href || caminho.startsWith(`${item.href}/`);
              return (
                <li key={item.href}>
                  <Link href={item.href} aria-current={atual ? 'page' : undefined}>
                    {item.rotulo}
                  </Link>
                </li>
              );
            },
          )}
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
