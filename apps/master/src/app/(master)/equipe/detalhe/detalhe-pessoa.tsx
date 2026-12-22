'use client';

import {
  type LinkAcesso,
  listaEquipeRespostaSchema,
  type PapelEquipe,
  papelEquipeSchema,
  pessoaComLinkRespostaSchema,
  type PessoaEquipe,
  pessoaEquipeSchema,
} from '@ecommerce/contratos';
import { Aviso, Campo, Carregando, formatarDataHora } from '@ecommerce/ui/painel';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ConfirmacaoComCodigo } from '../../../../componentes/confirmacao-com-codigo';
import { LinkGerado } from '../../../../componentes/link-gerado';
import { SeloSituacao } from '../../../../componentes/selo-situacao';
import { api, mensagemDeErro } from '../../../../lib/api';
import { problemaDoCodigo } from '../../../../lib/entrada';
import { acoesDaPessoa, textosDaReativacao } from '../../../../lib/equipe';
import { useEsquecerAoSair, useSessao } from '../../../../lib/sessao';
import { ROTULO_PAPEL } from '../../../../lib/textos';

type Acao = 'papel' | 'desativar' | 'reativar' | 'link' | 'segundo-fator';

export function DetalhePessoa() {
  const id = useSearchParams().get('id') ?? '';
  return (
    <>
      <p>
        <Link href="/equipe">Voltar à equipe</Link>
      </p>
      {/* `key`: outra pessoa recomeça do zero, sem o link da anterior. */}
      <Pessoa key={id} id={id} />
    </>
  );
}

/** Sai da lista: a API não tem rota para uma pessoa só. */
async function buscarPessoa(id: string, sinal?: AbortSignal): Promise<PessoaEquipe | undefined> {
  const { itens } = await api.requisitar('/master/equipe', listaEquipeRespostaSchema, { sinal });
  return itens.find((item) => item.id === id);
}

function Pessoa({ id }: { id: string }) {
  const { usuario, pode } = useSessao();
  const [pessoa, setPessoa] = useState<PessoaEquipe | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  // Só no estado: some ao sair da tela.
  const [link, setLink] = useState<LinkAcesso | null>(null);
  const [papel, setPapel] = useState<PapelEquipe | ''>('');
  const [semPapel, setSemPapel] = useState(false);
  const [ocupado, setOcupado] = useState<Acao | null>(null);
  const [resultado, setResultado] = useState<{ tipo: 'sucesso' | 'erro'; texto: string } | null>(
    null,
  );
  const caixaResultado = useRef<HTMLDivElement>(null);
  const campoPapel = useRef<HTMLSelectElement>(null);
  useEsquecerAoSair(() => setLink(null));

  useEffect(() => {
    const controle = new AbortController();
    buscarPessoa(id, controle.signal)
      .then((encontrada) => {
        if (controle.signal.aborted) return;
        if (encontrada) setPessoa(encontrada);
        else setErro('Pessoa não encontrada.');
      })
      .catch((falha: unknown) => {
        if (!controle.signal.aborted) setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
  }, [id]);

  // A confirmação some: sem levar o foco, quem usa o teclado se perde.
  useEffect(() => {
    if (resultado) caixaResultado.current?.focus();
  }, [resultado]);

  /**
   * Uma ação por vez. O código recusado volta para o campo da confirmação; os outros erros fecham a
   * confirmação e aparecem no alto da tela.
   */
  async function executar(acao: Acao, chamar: () => Promise<string | null>): Promise<boolean> {
    setOcupado(acao);
    setResultado(null);
    try {
      const texto = await chamar();
      if (texto) setResultado({ tipo: 'sucesso', texto });
    } catch (falha) {
      if (problemaDoCodigo(falha)) throw falha;
      setResultado({ tipo: 'erro', texto: mensagemDeErro(falha) });
      // A API pode ter gravado antes da falha, e o link na tela já não valer.
      setLink(null);
      await buscarPessoa(id)
        .then((atual) => atual && setPessoa(atual))
        .catch(() => undefined);
    } finally {
      setOcupado(null);
    }
    return true;
  }

  const mudarSituacao = (acao: 'desativar' | 'reativar', codigo: string, texto: string) =>
    executar(acao, async () => {
      setPessoa(
        await api.requisitar(`/master/equipe/${id}/${acao}`, pessoaEquipeSchema, {
          metodo: 'POST',
          corpo: { codigo },
        }),
      );
      return texto;
    });

  async function mudarPapel(codigo: string): Promise<boolean> {
    if (!papel) {
      setSemPapel(true);
      campoPapel.current?.focus();
      return false;
    }
    return executar('papel', async () => {
      const nova = await api.requisitar(`/master/equipe/${id}/papel`, pessoaEquipeSchema, {
        metodo: 'POST',
        corpo: { papel, codigo },
      });
      setPessoa(nova);
      setPapel('');
      return `Papel alterado para ${ROTULO_PAPEL[nova.papel]}. Já está valendo.`;
    });
  }

  const gerarLink = (refazerSegundoFator: boolean, codigo: string) =>
    executar(refazerSegundoFator ? 'segundo-fator' : 'link', async () => {
      const resposta = await api.requisitar(
        `/master/equipe/${id}/link`,
        pessoaComLinkRespostaSchema,
        { metodo: 'POST', corpo: { refazerSegundoFator, codigo } },
      );
      setPessoa(resposta.pessoa);
      setLink(resposta.link);
      // O próprio link recebe o foco.
      return null;
    });

  if (erro) return <Aviso tipo="erro">{erro}</Aviso>;
  if (!pessoa) return <Carregando />;

  const acoes = acoesDaPessoa(pessoa, usuario.id, pode);
  const { nome } = pessoa;
  const desabilitado = ocupado !== null;
  const reativacao = textosDaReativacao(pessoa);
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>{nome}</h1>
        <SeloSituacao pessoa={pessoa} />
      </div>

      {resultado ? (
        <div ref={caixaResultado} tabIndex={-1}>
          <Aviso tipo={resultado.tipo}>{resultado.texto}</Aviso>
        </div>
      ) : null}

      {/* Desativar a pessoa revoga o link: o que não é mais o aberto não fica na tela. */}
      {link && link.expiraEm === pessoa.linkAbertoAte ? (
        <LinkGerado key={link.token} link={link} nome={nome} />
      ) : null}

      <section className="secao" aria-labelledby="titulo-dados">
        <h2 id="titulo-dados">Dados</h2>
        <dl className="dados">
          <dt>E-mail</dt>
          <dd>{pessoa.email}</dd>
          <dt>Papel</dt>
          <dd>{ROTULO_PAPEL[pessoa.papel]}</dd>
          <dt>Cadastro</dt>
          <dd>{formatarDataHora(pessoa.criadaEm)}</dd>
          {pessoa.linkAbertoAte ? (
            <>
              <dt>Link sem uso</dt>
              <dd>Vale até {formatarDataHora(pessoa.linkAbertoAte)}</dd>
            </>
          ) : null}
        </dl>
      </section>

      {pessoa.id === usuario.id ? (
        <Aviso>
          <p>
            Esta é a sua ficha, e ninguém altera o próprio acesso. A senha e os códigos de
            recuperação ficam em <Link href="/conta">Minha conta</Link>.
          </p>
        </Aviso>
      ) : null}

      {acoes.mudarPapel ? (
        <section className="secao" aria-labelledby="titulo-papel">
          <h2 id="titulo-papel">Mudar o papel</h2>
          <ConfirmacaoComCodigo
            id="codigo-papel"
            descricao="O papel define o que a pessoa vê e faz no Master."
            rotulo="Mudar papel"
            pergunta={`Qual é o novo papel de ${nome}? Vale na hora.`}
            rotuloConfirmar="Confirmar papel"
            ocupado={ocupado === 'papel'}
            desabilitado={desabilitado}
            aoConfirmar={mudarPapel}
          >
            <Campo id="papel" rotulo="Papel" erro={semPapel ? 'Escolha o papel.' : undefined}>
              {(atributos) => (
                <select
                  {...atributos}
                  ref={campoPapel}
                  required
                  value={papel}
                  onChange={(evento) => {
                    setPapel(papelEquipeSchema.safeParse(evento.target.value).data ?? '');
                    setSemPapel(false);
                  }}
                >
                  <option value="">Escolha…</option>
                  {papelEquipeSchema.options
                    .filter((opcao) => opcao !== pessoa.papel)
                    .map((opcao) => (
                      <option key={opcao} value={opcao}>
                        {ROTULO_PAPEL[opcao]}
                      </option>
                    ))}
                </select>
              )}
            </Campo>
          </ConfirmacaoComCodigo>
        </section>
      ) : null}

      {acoes.gerarLink ? (
        <section className="secao" aria-labelledby="titulo-link">
          <h2 id="titulo-link">Link de senha</h2>
          <ConfirmacaoComCodigo
            id="codigo-link"
            descricao="Para quem ainda não definiu a senha, esqueceu a senha ou teve a conta bloqueada."
            rotulo="Gerar link de senha"
            pergunta={`Gerar um link para ${nome} definir a senha? O link anterior deixa de valer. O aplicativo autenticador continua o mesmo.`}
            rotuloConfirmar="Gerar link"
            ocupado={ocupado === 'link'}
            desabilitado={desabilitado}
            aoConfirmar={(codigo) => gerarLink(false, codigo)}
          />
        </section>
      ) : null}

      {acoes.refazerSegundoFator ? (
        <section className="secao" aria-labelledby="titulo-fator">
          <h2 id="titulo-fator">Segundo fator</h2>
          <ConfirmacaoComCodigo
            id="codigo-fator"
            descricao="Para quem perdeu ou trocou o celular."
            rotulo="Refazer o segundo fator"
            pergunta={`Refazer o segundo fator de ${nome}? O aplicativo e os códigos de recuperação deixam de valer, e as sessões abertas caem na hora. A pessoa só volta a entrar depois de usar o link que vai aparecer aqui.`}
            rotuloConfirmar="Refazer e gerar link"
            variante="perigo"
            ocupado={ocupado === 'segundo-fator'}
            desabilitado={desabilitado}
            aoConfirmar={(codigo) => gerarLink(true, codigo)}
          />
        </section>
      ) : null}

      {acoes.desativar ? (
        <section className="secao" aria-labelledby="titulo-desativar">
          <h2 id="titulo-desativar">Desativar</h2>
          <ConfirmacaoComCodigo
            id="codigo-desativar"
            descricao="Tira o acesso da pessoa ao Master. Dá para reativar depois."
            rotulo="Desativar pessoa"
            pergunta={`Desativar ${nome}? As sessões abertas caem na hora, e o link sem uso deixa de valer.`}
            rotuloConfirmar="Confirmar desativação"
            variante="perigo"
            ocupado={ocupado === 'desativar'}
            desabilitado={desabilitado}
            aoConfirmar={(codigo) =>
              mudarSituacao('desativar', codigo, `${nome} não entra mais no Master.`)
            }
          />
        </section>
      ) : null}

      {acoes.reativar ? (
        <section className="secao" aria-labelledby="titulo-reativar">
          <h2 id="titulo-reativar">Reativar</h2>
          <ConfirmacaoComCodigo
            id="codigo-reativar"
            descricao="A pessoa está sem acesso ao Master."
            rotulo="Reativar pessoa"
            pergunta={reativacao.pergunta}
            rotuloConfirmar="Confirmar reativação"
            ocupado={ocupado === 'reativar'}
            desabilitado={desabilitado}
            aoConfirmar={(codigo) => mudarSituacao('reativar', codigo, reativacao.resultado)}
          />
        </section>
      ) : null}
    </>
  );
}
