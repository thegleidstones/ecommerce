'use client';

import {
  type AtualizarOpcaoEntrada,
  atualizarOpcaoEntradaSchema,
  type AtualizarOpcaoValorEntrada,
  atualizarOpcaoValorEntradaSchema,
  type CriarOpcaoEntrada,
  criarOpcaoEntradaSchema,
  listaOpcoesRespostaSchema,
  type OpcaoResposta,
  opcaoRespostaSchema,
  type OpcaoValorEntrada,
  opcaoValorEntradaSchema,
  type OpcaoValorResposta,
  opcaoValorRespostaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { api, mensagemDeErro } from '../../../lib/api';
import { inteiroOuIndefinido, textoOuNulo } from '../../../lib/formatos';
import type { ErrosDe, Registrar } from '../../../lib/formulario';
import { useSessao } from '../../../lib/sessao';
import { aplicarProblemasDaApi } from '../../../lib/validacao';

type CampoOpcao = 'nome' | 'ordem';
type CampoValor = 'valor' | 'ordem' | 'corHex';

function porOrdem<T extends { ordem: number }>(itens: readonly T[]): T[] {
  return [...itens].sort((a, b) => a.ordem - b.ordem);
}

function CamposOpcao({
  prefixo,
  register,
  erros,
}: {
  prefixo: string;
  register: Registrar<CampoOpcao>;
  erros: ErrosDe<CampoOpcao>;
}) {
  return (
    <div className="grade-campos">
      <Campo
        id={`${prefixo}-nome`}
        rotulo="Nome da opção"
        dica="Ex.: Tamanho, Cor"
        erro={erros.nome?.message}
      >
        {(a) => <input {...a} type="text" maxLength={40} {...register('nome')} />}
      </Campo>
      <Campo id={`${prefixo}-ordem`} rotulo="Ordem" erro={erros.ordem?.message}>
        {(a) => (
          <input
            {...a}
            type="text"
            inputMode="numeric"
            {...register('ordem', { setValueAs: inteiroOuIndefinido })}
          />
        )}
      </Campo>
    </div>
  );
}

/** Nova opção (schema de criação do contrato); os valores entram depois, um a um. */
function NovaOpcao({ aoTerminar }: { aoTerminar: (mensagem: string) => void }) {
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<z.input<typeof criarOpcaoEntradaSchema>, unknown, CriarOpcaoEntrada>({
    resolver: zodResolver(criarOpcaoEntradaSchema),
    defaultValues: { nome: '', ordem: 0 },
  });
  const { errors, isSubmitting } = formulario.formState;

  async function salvar(entrada: CriarOpcaoEntrada) {
    setErro(null);
    try {
      const salva = await api.requisitar('/painel/opcoes', opcaoRespostaSchema, {
        metodo: 'POST',
        corpo: entrada,
      });
      formulario.reset({ nome: '', ordem: 0 });
      aoTerminar(`Opção “${salva.nome}” criada.`);
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
      className="pilha"
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <CamposOpcao
        prefixo="nova-opcao"
        register={(nome, opcoes) => formulario.register(nome, opcoes)}
        erros={errors}
      />
      <div>
        <Botao type="submit" variante="primario" ocupado={isSubmitting}>
          Criar opção
        </Botao>
      </div>
    </form>
  );
}

function EditarOpcao({
  opcao,
  aoTerminar,
}: {
  opcao: OpcaoResposta;
  aoTerminar: (mensagem: string | null) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<
    z.input<typeof atualizarOpcaoEntradaSchema>,
    unknown,
    AtualizarOpcaoEntrada
  >({
    resolver: zodResolver(atualizarOpcaoEntradaSchema),
    defaultValues: { nome: opcao.nome, ordem: opcao.ordem },
  });
  const { errors, isSubmitting } = formulario.formState;

  async function salvar(entrada: AtualizarOpcaoEntrada) {
    setErro(null);
    try {
      const salva = await api.requisitar(`/painel/opcoes/${opcao.id}`, opcaoRespostaSchema, {
        metodo: 'PATCH',
        corpo: entrada,
      });
      aoTerminar(`Opção “${salva.nome}” salva.`);
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
      className="pilha"
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <CamposOpcao
        prefixo={`opcao-${opcao.id}`}
        register={(nome, opcoes) => formulario.register(nome, opcoes)}
        erros={errors}
      />
      <div className="linha">
        <Botao type="submit" variante="primario" ocupado={isSubmitting}>
          Salvar opção
        </Botao>
        <Botao variante="discreto" onClick={() => aoTerminar(null)}>
          Cancelar
        </Botao>
      </div>
    </form>
  );
}

function CamposValor({
  prefixo,
  rotulo,
  cor,
  register,
  erros,
}: {
  prefixo: string;
  rotulo: string;
  cor: string | null | undefined;
  register: Registrar<CampoValor>;
  erros: ErrosDe<CampoValor>;
}) {
  return (
    <div className="grade-campos">
      <Campo id={`${prefixo}-valor`} rotulo={rotulo} erro={erros.valor?.message}>
        {(a) => <input {...a} type="text" maxLength={40} {...register('valor')} />}
      </Campo>
      <Campo id={`${prefixo}-ordem`} rotulo="Ordem" erro={erros.ordem?.message}>
        {(a) => (
          <input
            {...a}
            type="text"
            inputMode="numeric"
            {...register('ordem', { setValueAs: inteiroOuIndefinido })}
          />
        )}
      </Campo>
      <Campo
        id={`${prefixo}-cor`}
        rotulo={
          <>
            Amostra de cor (opcional){' '}
            {cor && /^#[0-9a-fA-F]{6}$/.test(cor) ? (
              <span className="amostra-cor" style={{ background: cor }} aria-hidden="true" />
            ) : null}
          </>
        }
        dica="Formato #RRGGBB. Ex.: #1E40AF"
        erro={erros.corHex?.message}
      >
        {(a) => (
          <input
            {...a}
            type="text"
            maxLength={7}
            autoCapitalize="none"
            spellCheck={false}
            {...register('corHex', { setValueAs: textoOuNulo })}
          />
        )}
      </Campo>
    </div>
  );
}

/** Novo valor (schema do valor no contrato). */
function NovoValor({
  opcao,
  proximaOrdem,
  aoTerminar,
}: {
  opcao: OpcaoResposta;
  proximaOrdem: number;
  aoTerminar: (mensagem: string) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<z.input<typeof opcaoValorEntradaSchema>, unknown, OpcaoValorEntrada>({
    resolver: zodResolver(opcaoValorEntradaSchema),
    defaultValues: { valor: '', ordem: proximaOrdem, corHex: null },
  });
  const { errors, isSubmitting } = formulario.formState;

  async function salvar(entrada: OpcaoValorEntrada) {
    setErro(null);
    try {
      const salvo = await api.requisitar(
        `/painel/opcoes/${opcao.id}/valores`,
        opcaoValorRespostaSchema,
        {
          metodo: 'POST',
          corpo: entrada,
        },
      );
      formulario.reset({ valor: '', ordem: salvo.ordem + 1, corHex: null });
      aoTerminar(`Valor “${salvo.valor}” adicionado.`);
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
      className="pilha"
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <CamposValor
        prefixo={`novo-valor-${opcao.id}`}
        rotulo={`Novo valor de ${opcao.nome}`}
        cor={formulario.watch('corHex')}
        register={(nome, opcoes) => formulario.register(nome, opcoes)}
        erros={errors}
      />
      <div>
        <Botao type="submit" ocupado={isSubmitting}>
          Adicionar valor
        </Botao>
      </div>
    </form>
  );
}

function EditarValor({
  opcao,
  valor,
  aoTerminar,
}: {
  opcao: OpcaoResposta;
  valor: OpcaoValorResposta;
  aoTerminar: (mensagem: string | null) => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const formulario = useForm<
    z.input<typeof atualizarOpcaoValorEntradaSchema>,
    unknown,
    AtualizarOpcaoValorEntrada
  >({
    resolver: zodResolver(atualizarOpcaoValorEntradaSchema),
    defaultValues: { valor: valor.valor, ordem: valor.ordem, corHex: valor.corHex },
  });
  const { errors, isSubmitting } = formulario.formState;

  async function salvar(entrada: AtualizarOpcaoValorEntrada) {
    setErro(null);
    try {
      const salvo = await api.requisitar(
        `/painel/opcoes/${opcao.id}/valores/${valor.id}`,
        opcaoValorRespostaSchema,
        { metodo: 'PATCH', corpo: entrada },
      );
      aoTerminar(`Valor “${salvo.valor}” salvo.`);
    } catch (falha) {
      if (!aplicarProblemasDaApi(falha, formulario.setError)) setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(salvar)(evento)}
      className="pilha"
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <CamposValor
        prefixo={`valor-${valor.id}`}
        rotulo="Valor"
        cor={formulario.watch('corHex')}
        register={(nome, opcoes) => formulario.register(nome, opcoes)}
        erros={errors}
      />
      <div className="linha">
        <Botao type="submit" ocupado={isSubmitting}>
          Salvar valor
        </Botao>
        <Botao variante="discreto" onClick={() => aoTerminar(null)}>
          Cancelar
        </Botao>
      </div>
    </form>
  );
}

function CartaoOpcao({
  opcao,
  podeEditar,
  aoMudar,
  aoErro,
}: {
  opcao: OpcaoResposta;
  podeEditar: boolean;
  aoMudar: (mensagem: string | null) => Promise<void>;
  aoErro: (mensagem: string) => void;
}) {
  const [editandoOpcao, setEditandoOpcao] = useState(false);
  const [editandoValor, setEditandoValor] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const valores = porOrdem(opcao.valores);
  const proximaOrdem = valores.length > 0 ? valores.at(-1)!.ordem + 1 : 0;

  async function executar(acao: () => Promise<void>, mensagem: string) {
    setOcupado(true);
    try {
      await acao();
      await aoMudar(mensagem);
    } catch (falha) {
      aoErro(mensagemDeErro(falha));
      await aoMudar(null);
    } finally {
      setOcupado(false);
    }
  }

  function mover(indice: number, direcao: -1 | 1) {
    const nova = [...valores];
    const destino = indice + direcao;
    [nova[indice], nova[destino]] = [nova[destino]!, nova[indice]!];
    void executar(async () => {
      for (const [ordem, valor] of nova.entries()) {
        if (valor.ordem === ordem) continue;
        await api.requisitar(
          `/painel/opcoes/${opcao.id}/valores/${valor.id}`,
          opcaoValorRespostaSchema,
          {
            metodo: 'PATCH',
            corpo: atualizarOpcaoValorEntradaSchema.parse({ ordem }),
          },
        );
      }
    }, 'Ordem salva.');
  }

  return (
    <li className="cartao pilha" aria-busy={ocupado || undefined}>
      <div className="linha" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>{opcao.nome}</h2>
        {podeEditar && !editandoOpcao ? (
          <div className="linha">
            <Botao onClick={() => setEditandoOpcao(true)} aria-label={`Renomear ${opcao.nome}`}>
              Renomear
            </Botao>
            <Botao
              variante="perigo"
              disabled={ocupado}
              aria-label={`Excluir ${opcao.nome}`}
              onClick={() => {
                if (!window.confirm(`Excluir a opção “${opcao.nome}” e seus valores?`)) return;
                void executar(
                  () => api.executar(`/painel/opcoes/${opcao.id}`, { metodo: 'DELETE' }),
                  `Opção “${opcao.nome}” excluída.`,
                );
              }}
            >
              Excluir
            </Botao>
          </div>
        ) : null}
      </div>
      {editandoOpcao ? (
        <EditarOpcao
          opcao={opcao}
          aoTerminar={(mensagem) => {
            setEditandoOpcao(false);
            if (mensagem) void aoMudar(mensagem);
          }}
        />
      ) : null}
      {valores.length === 0 ? (
        <p>Nenhum valor ainda.</p>
      ) : (
        <ol className="cartoes" aria-label={`Valores de ${opcao.nome}`}>
          {valores.map((valor, indice) => (
            <li key={valor.id} className="cartao">
              <div
                className="linha"
                style={{ justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span>
                  {valor.corHex ? (
                    <span
                      className="amostra-cor"
                      style={{ background: valor.corHex }}
                      aria-hidden="true"
                    />
                  ) : null}{' '}
                  {valor.valor} <small>(ordem {valor.ordem})</small>
                </span>
                {podeEditar && editandoValor !== valor.id ? (
                  <div className="linha">
                    <Botao
                      disabled={indice === 0 || ocupado}
                      onClick={() => mover(indice, -1)}
                      aria-label={`Mover ${valor.valor} para cima`}
                    >
                      ↑
                    </Botao>
                    <Botao
                      disabled={indice === valores.length - 1 || ocupado}
                      onClick={() => mover(indice, 1)}
                      aria-label={`Mover ${valor.valor} para baixo`}
                    >
                      ↓
                    </Botao>
                    <Botao
                      onClick={() => setEditandoValor(valor.id)}
                      aria-label={`Editar ${valor.valor}`}
                    >
                      Editar
                    </Botao>
                    <Botao
                      variante="perigo"
                      disabled={ocupado}
                      aria-label={`Excluir ${valor.valor}`}
                      onClick={() => {
                        if (!window.confirm(`Excluir o valor “${valor.valor}”?`)) return;
                        void executar(
                          () =>
                            api.executar(`/painel/opcoes/${opcao.id}/valores/${valor.id}`, {
                              metodo: 'DELETE',
                            }),
                          `Valor “${valor.valor}” excluído.`,
                        );
                      }}
                    >
                      Excluir
                    </Botao>
                  </div>
                ) : null}
              </div>
              {editandoValor === valor.id ? (
                <EditarValor
                  opcao={opcao}
                  valor={valor}
                  aoTerminar={(mensagem) => {
                    setEditandoValor(null);
                    if (mensagem) void aoMudar(mensagem);
                  }}
                />
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {podeEditar ? (
        <details>
          <summary className="botao botao-discreto">Adicionar valor a {opcao.nome}</summary>
          <div style={{ marginTop: 'var(--espaco-3)' }}>
            <NovoValor
              opcao={opcao}
              proximaOrdem={proximaOrdem}
              aoTerminar={(mensagem) => {
                if (mensagem) void aoMudar(mensagem);
              }}
            />
          </div>
        </details>
      ) : null}
    </li>
  );
}

export function Opcoes() {
  const { pode } = useSessao();
  const podeEditar = pode('catalogo.editar');
  const [opcoes, setOpcoes] = useState<OpcaoResposta[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    try {
      const lista = await api.requisitar('/painel/opcoes', listaOpcoesRespostaSchema);
      setOpcoes(porOrdem(lista.itens));
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function aoMudar(mensagem: string | null) {
    if (mensagem) {
      setErro(null);
      setSucesso(mensagem);
    }
    await carregar();
  }

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Opções de variação</h1>
      </div>
      <p className="dica">
        Opções como Tamanho e Cor valem para todos os produtos da loja. A ordem dos valores é a
        ordem em que aparecem na loja (P, M, G…).
      </p>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {sucesso ? <Aviso tipo="sucesso">{sucesso}</Aviso> : null}
      {podeEditar ? (
        <section className="secao" aria-labelledby="titulo-nova-opcao">
          <h2 id="titulo-nova-opcao">Nova opção</h2>
          <NovaOpcao aoTerminar={(mensagem) => void aoMudar(mensagem)} />
        </section>
      ) : null}
      {opcoes === null ? (
        <Carregando />
      ) : opcoes.length === 0 ? (
        <p>Nenhuma opção cadastrada.</p>
      ) : (
        <ul className="cartoes" aria-label="Opções da loja">
          {opcoes.map((opcao) => (
            <CartaoOpcao
              key={opcao.id}
              opcao={opcao}
              podeEditar={podeEditar}
              aoMudar={aoMudar}
              aoErro={(mensagem) => {
                setSucesso(null);
                setErro(mensagem);
              }}
            />
          ))}
        </ul>
      )}
    </>
  );
}
