import type { Metadata } from 'next';
import Link from 'next/link';
import { SenhaPorLink } from '../../componentes/senha-por-link';
import { CONSULTA_SENHA_CRIADA } from '../../lib/senha';

export const metadata: Metadata = { title: 'Criar senha | Painel do lojista' };

/** Primeira senha do dono, pelo link do convite (etapa 6, fatia 3a). */
export default function PaginaDefinirSenha() {
  return (
    <main className="conteudo-estreito">
      <h1>Criar a sua senha</h1>
      <SenhaPorLink
        rota="/painel/auth/definir-senha"
        parametro="convite"
        rotuloBotao="Criar senha"
        consulta={CONSULTA_SENHA_CRIADA}
        textoRecusado="Ele venceu, já foi usado ou foi trocado por um mais novo. Procure o convite mais recente no seu e-mail ou peça outro à equipe da plataforma."
        textoIncompleto="Abra esta página pelo botão do e-mail de convite. Se ele não funcionar, peça outro convite à equipe da plataforma."
      >
        <p>
          Já criou a sua senha? <Link href="/entrar">Entrar no painel</Link>
        </p>
      </SenhaPorLink>
    </main>
  );
}
