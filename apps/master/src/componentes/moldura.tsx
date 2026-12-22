'use client';

import type { PermissaoEquipe } from '@ecommerce/contratos';
import { Aviso, Botao, Carregando } from '@ecommerce/ui/painel';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { mensagemDeErro } from '../lib/api';
import { ProvedorSessao, sair, useSessao } from '../lib/sessao';
import { ROTULO_PAPEL } from '../lib/textos';

const ITENS_MENU: readonly { href: string; rotulo: string; permissao: PermissaoEquipe }[] = [
  { href: '/lojas', rotulo: 'Lojas', permissao: 'lojas.ler' },
  { href: '/problemas', rotulo: 'Problemas', permissao: 'eventos.reenviar' },
  { href: '/equipe', rotulo: 'Equipe', permissao: 'equipe.gerir' },
];

function Topo({ aoFalharSaida }: { aoFalharSaida: (mensagem: string | null) => void }) {
  const { usuario, pode } = useSessao();
  const caminho = usePathname();
  const [saindo, setSaindo] = useState(false);

  async function aoSair() {
    setSaindo(true);
    aoFalharSaida(null);
    try {
      await sair();
    } catch (falha) {
      setSaindo(false);
      aoFalharSaida(`Você ainda não saiu. ${mensagemDeErro(falha)}`);
    }
  }

  return (
    <header className="topo">
      <div className="topo-linha">
        <p className="topo-loja" title={usuario.nome}>
          Master · {usuario.nome} <span className="etiqueta">{ROTULO_PAPEL[usuario.papel]}</span>
        </p>
        <div className="topo-acoes">
          <Link
            href="/conta"
            className="botao botao-discreto"
            aria-current={caminho === '/conta' ? 'page' : undefined}
          >
            Minha conta
          </Link>
          <Botao variante="discreto" ocupado={saindo} onClick={() => void aoSair()}>
            Sair
          </Botao>
        </div>
      </div>
      <nav className="navegacao" aria-label="Principal">
        <ul>
          {ITENS_MENU.filter((item) => pode(item.permissao)).map((item) => {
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

/** Moldura das telas autenticadas: sessão da equipe, topo e navegação. */
export function Moldura({ children }: { children: ReactNode }) {
  const [erroSaida, setErroSaida] = useState<string | null>(null);
  return (
    <ProvedorSessao
      carregando={
        <main className="conteudo-estreito">
          <Carregando texto="Abrindo o Master…" />
        </main>
      }
    >
      <a href="#conteudo" className="pular-conteudo">
        Pular para o conteúdo
      </a>
      <Topo aoFalharSaida={setErroSaida} />
      <main id="conteudo" className="conteudo">
        {erroSaida ? <Aviso tipo="erro">{erroSaida}</Aviso> : null}
        {children}
      </main>
    </ProvedorSessao>
  );
}
