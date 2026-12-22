import type { Metadata } from 'next';
import Link from 'next/link';
import { SenhaPorLink } from '../../componentes/senha-por-link';
import { CONSULTA_SENHA_REDEFINIDA } from '../../lib/senha';

export const metadata: Metadata = { title: 'Criar senha nova | Painel do lojista' };

/** Senha nova pelo link de "Esqueci a senha" (etapa 6, fatia 3b). */
export default function PaginaRedefinirSenha() {
  return (
    <main className="conteudo-estreito">
      <h1>Criar uma senha nova</h1>
      <SenhaPorLink
        rota="/painel/auth/redefinir-senha"
        parametro="token"
        rotuloBotao="Salvar senha nova"
        consulta={CONSULTA_SENHA_REDEFINIDA}
        textoRecusado="Ele venceu, já foi usado ou a senha foi trocada depois do pedido. Peça outro link."
        textoIncompleto="Abra esta página pelo botão do e-mail. Se ele não funcionar, peça outro link."
      >
        <p>
          <Link href="/esqueci-senha">Pedir outro link</Link>
        </p>
      </SenhaPorLink>
    </main>
  );
}
