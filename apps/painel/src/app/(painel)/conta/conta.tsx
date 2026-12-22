'use client';

import { useEffect, useRef, useState } from 'react';
import { Aviso } from '../../../componentes/aviso';
import { FormularioSenha } from '../../../componentes/formulario-senha';
import { api } from '../../../lib/api';
import { type SessaoLojista, useSessao } from '../../../lib/sessao';
import { SecaoAvisos } from './secao-avisos';

export function Conta() {
  const sessao = useSessao();
  if (sessao.tipo === 'lojista') return <ContaLojista sessao={sessao} />;
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Minha conta</h1>
      </div>
      <Aviso tipo="alerta" titulo="Não disponível no acesso de suporte.">
        <p>A senha e os avisos por e-mail são de cada pessoa da loja.</p>
      </Aviso>
    </>
  );
}

/**
 * Minha conta: dados de quem entrou e troca de senha, para todos os papéis (etapa 6, fatia 3b), e os
 * avisos por e-mail, para quem os recebe (fatia 4c).
 */
function ContaLojista({ sessao: { usuario, pode } }: { sessao: SessaoLojista }) {
  const [trocas, setTrocas] = useState(0);
  const resultado = useRef<HTMLDivElement>(null);

  // O formulário recomeça vazio a cada troca: sem isto, o foco do teclado se perde.
  useEffect(() => {
    if (trocas > 0) resultado.current?.focus();
  }, [trocas]);

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Minha conta</h1>
      </div>
      <section className="secao" aria-labelledby="titulo-dados">
        <h2 id="titulo-dados">Seus dados</h2>
        <p>
          {usuario.nome}
          <br />
          {usuario.email}
        </p>
      </section>
      {pode('avisos.receber') ? <SecaoAvisos /> : null}
      <section className="secao" aria-labelledby="titulo-senha">
        <h2 id="titulo-senha">Trocar a senha</h2>
        {trocas > 0 ? (
          <div ref={resultado} tabIndex={-1}>
            <Aviso tipo="sucesso">
              Senha alterada. Você continua aqui; nos outros aparelhos, é preciso entrar de novo.
            </Aviso>
          </div>
        ) : null}
        <FormularioSenha
          key={trocas}
          pedirAtual
          rotuloBotao="Trocar senha"
          aoEnviar={async (senhaNova, senhaAtual) => {
            await api.executar('/painel/auth/trocar-senha', {
              metodo: 'POST',
              corpo: { senhaAtual, senhaNova },
            });
            setTrocas((n) => n + 1);
          }}
        />
      </section>
    </>
  );
}
