'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Aviso, Carregando } from '../../componentes/aviso';
import { FormularioSenha } from '../../componentes/formulario-senha';
import { api, ErroApi } from '../../lib/api';
import { CONSULTA_SENHA_CRIADA, lerConvite } from '../../lib/senha';
import { sair } from '../../lib/sessao';

type Etapa =
  | { tipo: 'lendo' }
  | { tipo: 'formulario'; convite: string }
  | { tipo: 'sem_convite' | 'recusado' };

/**
 * Primeira senha do dono, pelo link do e-mail (etapa 6, fatia 3a). O convite sai da barra de
 * endereço logo ao montar e fica só em memória.
 */
export function DefinirSenha() {
  const [etapa, setEtapa] = useState<Etapa>({ tipo: 'lendo' });

  useEffect(() => {
    function ler() {
      const convite = lerConvite(window.location.hash);
      if (window.location.hash) {
        window.history.replaceState(null, '', window.location.pathname);
      }
      // O StrictMode roda o efeito duas vezes: a segunda lê a URL já limpa e mantém o que havia.
      setEtapa((atual) => {
        if (convite) return { tipo: 'formulario', convite };
        return atual.tipo === 'lendo' ? { tipo: 'sem_convite' } : atual;
      });
    }
    ler();
    // Outro link colado na mesma aba muda só o fragmento, sem recarregar a página.
    window.addEventListener('hashchange', ler);
    return () => window.removeEventListener('hashchange', ler);
  }, []);

  if (etapa.tipo === 'lendo') return <Carregando />;

  if (etapa.tipo === 'formulario') {
    const { convite } = etapa;
    return (
      <FormularioSenha
        // Outro convite começa com o formulário vazio.
        key={convite}
        rotuloBotao="Criar senha"
        aoEnviar={async (senha) => {
          try {
            await api.executar('/painel/auth/definir-senha', {
              metodo: 'POST',
              corpo: { convite, senha },
              semRedirecionar: true,
            });
          } catch (falha) {
            // 400 sem campo apontado é o convite recusado; com campo, é a senha.
            if (falha instanceof ErroApi && falha.status === 400 && !falha.problemas.length) {
              setEtapa({ tipo: 'recusado' });
              return;
            }
            throw falha;
          }
          // Este navegador pode estar com a sessão de outra pessoa: sai antes de entrar.
          await sair(CONSULTA_SENHA_CRIADA);
        }}
      />
    );
  }

  return (
    <>
      <Aviso
        tipo="erro"
        titulo={etapa.tipo === 'recusado' ? 'Este link não vale mais.' : 'Link incompleto.'}
      >
        <p>
          {etapa.tipo === 'recusado'
            ? 'Ele venceu, já foi usado ou foi trocado por um mais novo. Procure o convite mais recente no seu e-mail ou peça outro à equipe da plataforma.'
            : 'Abra esta página pelo botão do e-mail de convite. Se ele não funcionar, peça outro convite à equipe da plataforma.'}
        </p>
      </Aviso>
      <p>
        Já criou a sua senha? <Link href="/entrar">Entrar no painel</Link>
      </p>
    </>
  );
}
