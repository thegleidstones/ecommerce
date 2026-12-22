'use client';

import { codigosRecuperacaoRespostaSchema } from '@ecommerce/contratos';
import { Aviso, FormularioSenha } from '@ecommerce/ui/painel';
import { useEffect, useRef, useState } from 'react';
import { CodigosRecuperacao } from '../../../componentes/codigos-recuperacao';
import { ConfirmacaoComCodigo } from '../../../componentes/confirmacao-com-codigo';
import { api, mensagemDeErro } from '../../../lib/api';
import { problemaDoCodigo } from '../../../lib/entrada';
import { useEsquecerAoSair, useSessao } from '../../../lib/sessao';
import { ROTULO_PAPEL } from '../../../lib/textos';
import '../../../lib/validacao';

/** Minha conta: dados, senha e códigos de recuperação de quem entrou, em qualquer papel. */
export function Conta() {
  const { usuario } = useSessao();
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Minha conta</h1>
      </div>
      <section className="secao" aria-labelledby="titulo-dados">
        <h2 id="titulo-dados">Seus dados</h2>
        <dl className="dados">
          <dt>Nome</dt>
          <dd>{usuario.nome}</dd>
          <dt>E-mail</dt>
          <dd>{usuario.email}</dd>
          <dt>Papel</dt>
          <dd>{ROTULO_PAPEL[usuario.papel]}</dd>
        </dl>
      </section>
      <SecaoSenha />
      <SecaoCodigos />
    </>
  );
}

function SecaoSenha() {
  const [trocas, setTrocas] = useState(0);
  const resultado = useRef<HTMLDivElement>(null);

  // O formulário recomeça vazio a cada troca: sem isto, o foco do teclado se perde.
  useEffect(() => {
    if (trocas > 0) resultado.current?.focus();
  }, [trocas]);

  return (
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
          await api.executar('/master/auth/trocar-senha', {
            metodo: 'POST',
            corpo: { senhaAtual, senhaNova },
          });
          setTrocas((n) => n + 1);
        }}
      />
    </section>
  );
}

function SecaoCodigos() {
  // Só no estado: somem ao sair da tela.
  const [codigos, setCodigos] = useState<string[] | null>(null);
  const [gerando, setGerando] = useState(false);
  const [resultado, setResultado] = useState<{ tipo: 'sucesso' | 'erro'; texto: string } | null>(
    null,
  );
  const caixaResultado = useRef<HTMLDivElement>(null);
  useEsquecerAoSair(() => setCodigos(null));

  useEffect(() => {
    if (resultado) caixaResultado.current?.focus();
  }, [resultado]);

  async function gerar(codigo: string): Promise<boolean> {
    setGerando(true);
    setResultado(null);
    try {
      const resposta = await api.requisitar(
        '/master/auth/codigos-recuperacao',
        codigosRecuperacaoRespostaSchema,
        { metodo: 'POST', corpo: { codigo } },
      );
      setCodigos(resposta.codigos);
    } catch (falha) {
      if (problemaDoCodigo(falha)) throw falha;
      setResultado({ tipo: 'erro', texto: mensagemDeErro(falha) });
    } finally {
      setGerando(false);
    }
    return true;
  }

  if (codigos) {
    return (
      <div className="secao">
        <CodigosRecuperacao
          codigos={codigos}
          substituiram
          rotuloSeguir="Concluir"
          aoSeguir={() => {
            setCodigos(null);
            setResultado({ tipo: 'sucesso', texto: 'Só os códigos novos valem agora.' });
          }}
        />
      </div>
    );
  }
  return (
    <section className="secao" aria-labelledby="titulo-codigos">
      <h2 id="titulo-codigos">Códigos de recuperação</h2>
      {resultado ? (
        <div ref={caixaResultado} tabIndex={-1}>
          <Aviso tipo={resultado.tipo}>{resultado.texto}</Aviso>
        </div>
      ) : null}
      <ConfirmacaoComCodigo
        id="codigo-codigos"
        descricao="Servem para entrar sem o celular. Gere outros se perdeu os seus ou se já usou quase todos."
        rotulo="Gerar códigos novos"
        pergunta="Gerar códigos novos? Os anteriores deixam de valer na hora."
        rotuloConfirmar="Gerar códigos"
        ocupado={gerando}
        desabilitado={gerando}
        aoConfirmar={gerar}
      />
    </section>
  );
}
