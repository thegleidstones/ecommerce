'use client';

import type { LinkAcesso } from '@ecommerce/contratos';
import { Botao, Campo, formatarDataHora } from '@ecommerce/ui/painel';
import { useRef, useState } from 'react';
import { montarLink } from '../lib/equipe';
import { TituloEtapa } from './titulo-etapa';

/** Link de acesso recém-gerado. Quem usa este componente o guarda só na memória. */
export function LinkGerado({ link, nome }: { link: LinkAcesso; nome: string }) {
  const [copia, setCopia] = useState<'copiado' | 'falhou' | null>(null);
  const campo = useRef<HTMLInputElement>(null);
  const endereco = montarLink(window.location.origin, link.token);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(endereco);
      setCopia('copiado');
    } catch {
      setCopia('falhou');
      campo.current?.focus();
      campo.current?.select();
    }
  }

  return (
    <section className="secao pilha">
      <TituloEtapa>Link de acesso de {nome}</TituloEtapa>
      <p>
        Entregue o link só a {nome}, por um canal seguro: quem o abrir define a senha. Ele vale uma
        vez, até {formatarDataHora(link.expiraEm)}, e <strong>não aparece de novo</strong> depois
        que você sair desta tela.
      </p>
      <Campo id="link-acesso" rotulo="Link">
        {(atributos) => (
          <input
            {...atributos}
            ref={campo}
            type="text"
            readOnly
            value={endereco}
            onFocus={(evento) => evento.target.select()}
          />
        )}
      </Campo>
      <div className="linha" style={{ alignItems: 'center' }}>
        <Botao variante="primario" onClick={() => void copiar()}>
          Copiar
        </Botao>
        <span role="status">
          {copia === 'copiado' ? 'Link copiado.' : null}
          {copia === 'falhou' ? 'O navegador não deixou copiar. Copie o link selecionado.' : null}
        </span>
      </div>
    </section>
  );
}
