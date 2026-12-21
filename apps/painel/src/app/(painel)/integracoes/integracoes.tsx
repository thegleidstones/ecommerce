'use client';

import type {
  AmbienteIntegracao,
  CategoriaIntegracao,
  ConectarIntegracaoCorpo,
  FreteLojaResposta,
  IntegracaoResposta,
  ListaIntegracoesResposta,
  MetodoPagamento,
  ProvedorPagamentoNome,
} from '@ecommerce/contratos';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { clienteDaLoja, ErroApi, mensagemDeErro } from '../../../lib/api';
import { lerDadosEnvio } from '../../../lib/frete';
import {
  alterarMetodos,
  ativarIntegracao,
  autorizarFrete,
  conectarIntegracao,
  desativarIntegracao,
  desconectarFrete,
  descricaoProvedor,
  integracoesDaCategoria,
  listarIntegracoes,
  mensagemConflitoIntegracao,
  mensagemErroConexao,
  nomeProvedor,
  ROTULO_FORMA_PAGAMENTO,
  testarIntegracao,
  testeConcluido,
} from '../../../lib/integracoes';
import { useSessao } from '../../../lib/sessao';
import { type Acao, CartaoIntegracao, chaveIntegracao, type Ocupado } from './cartao-integracao';
import { type CargaDadosEnvio, DadosEnvio } from './dados-envio';

/** Intervalo e prazo da espera pelo resultado do teste (roda no worker). */
const INTERVALO_TESTE_MS = 2_000;
const PRAZO_TESTE_MS = 30_000;

type Resultado = { tipo: 'sucesso' | 'erro' | 'alerta'; mensagem: string };

/** Teste pedido e ainda sem resultado: `testadaEm` no momento do pedido. */
type TestePendente = {
  categoria: CategoriaIntegracao;
  provedor: string;
  antes: string | null;
  esgotado: boolean;
};

const esperar = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

/** O que muda no texto entre pagamento e frete. */
const TEXTOS: Record<
  CategoriaIntegracao,
  { ativado: string; ativeParaUsar: string; desativar: string }
> = {
  pagamento: {
    ativado: 'A loja já aceita pagamentos por ele.',
    ativeParaUsar: 'Ative para começar a receber.',
    desativar: 'Sem um provedor ativo, a loja para de aceitar pagamentos.',
  },
  frete: {
    ativado: 'A loja já calcula o frete por ele.',
    ativeParaUsar: 'Ative para calcular o frete no checkout.',
    desativar: 'Sem um provedor de frete ativo, os clientes não conseguem finalizar a compra.',
  },
};

function buscar(
  lista: ListaIntegracoesResposta,
  categoria: CategoriaIntegracao,
  provedor: string,
): IntegracaoResposta | undefined {
  return integracoesDaCategoria(lista, categoria).find((i) => i.provedor === provedor);
}

/** Tela Integrações (etapa 5, fatias 2 e 8b): só o dono (a API confere de novo). */
export function Integracoes() {
  const { pode } = useSessao();
  if (!pode('integracoes.gerir')) {
    return (
      <>
        <div className="cabecalho-pagina">
          <h1>Integrações</h1>
        </div>
        <Aviso>Só o dono da loja gerencia integrações.</Aviso>
      </>
    );
  }
  return <TelaIntegracoes />;
}

function TelaIntegracoes() {
  const { loja } = useSessao();
  const api = useMemo(() => clienteDaLoja(loja.id), [loja.id]);
  const [dados, setDados] = useState<ListaIntegracoesResposta | null>(null);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [envio, setEnvio] = useState<CargaDadosEnvio>({ tipo: 'carregando' });
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [ocupado, setOcupado] = useState<Ocupado>(null);
  const [teste, setTeste] = useState<TestePendente | null>(null);
  /** Chave (categoria e provedor) do cartão com o formulário aberto. */
  const [formulario, setFormulario] = useState<string | null>(null);
  // A espera do teste para quando a tela sai.
  const montada = useRef(true);
  useEffect(() => {
    montada.current = true;
    return () => {
      montada.current = false;
    };
  }, []);

  const recarregar = useCallback(async () => {
    const lista = await listarIntegracoes(api);
    if (montada.current) setDados(lista);
    return lista;
  }, [api]);

  const carregarEnvio = useCallback(() => {
    setEnvio({ tipo: 'carregando' });
    lerDadosEnvio(api)
      .then((lidos) => {
        if (montada.current) setEnvio({ tipo: 'pronta', dados: lidos });
      })
      .catch((falha: unknown) => {
        if (montada.current) setEnvio({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
      });
  }, [api]);

  useEffect(() => {
    recarregar().catch((falha: unknown) => setErroCarga(mensagemDeErro(falha)));
    carregarEnvio();
  }, [recarregar, carregarEnvio]);

  async function tratarFalha(falha: unknown) {
    if (falha instanceof ErroApi && (falha.status === 404 || falha.status === 409)) {
      const mensagem =
        falha.status === 409 ? mensagemConflitoIntegracao(falha.corpo) : falha.message;
      setResultado({ tipo: 'erro', mensagem });
      await recarregar().catch(() => undefined);
      return;
    }
    setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
  }

  async function executar(
    categoria: CategoriaIntegracao,
    provedor: string,
    acao: Acao,
    tarefa: () => Promise<void>,
  ) {
    setResultado(null);
    setOcupado({ chave: chaveIntegracao(categoria, provedor), acao });
    try {
      await tarefa();
    } catch (falha) {
      await tratarFalha(falha);
    } finally {
      if (montada.current) setOcupado(null);
    }
  }

  /** Mostra o resultado do teste que terminou. */
  function anunciarTeste(categoria: CategoriaIntegracao, integracao: IntegracaoResposta) {
    setTeste(null);
    const nome = nomeProvedor(categoria, integracao.provedor);
    if (integracao.statusConexao !== 'ok') {
      const codigo = integracao.erroCodigo ?? 'erro_desconhecido';
      setResultado({
        tipo: 'erro',
        mensagem: `O teste com ${nome} falhou: ${mensagemErroConexao(codigo, categoria)}`,
      });
      return;
    }
    const semAtivar = descricaoProvedor(categoria, integracao.provedor)?.ativacaoIndisponivel;
    setResultado({
      tipo: 'sucesso',
      mensagem:
        integracao.ativa || semAtivar
          ? `Conexão com ${nome} confirmada.`
          : `Conexão com ${nome} confirmada. ${TEXTOS[categoria].ativeParaUsar}`,
    });
  }

  /** Relê a lista a cada 2 s até o resultado chegar ou o prazo passar. */
  async function aguardarTeste(pendente: TestePendente) {
    const limite = Date.now() + PRAZO_TESTE_MS;
    while (Date.now() < limite) {
      await esperar(INTERVALO_TESTE_MS);
      if (!montada.current) return;
      const agora = buscar(await recarregar(), pendente.categoria, pendente.provedor);
      if (testeConcluido({ testadaEm: pendente.antes }, agora)) {
        anunciarTeste(pendente.categoria, agora!);
        return;
      }
    }
    setTeste({ ...pendente, esgotado: true });
  }

  function testar(categoria: CategoriaIntegracao, provedor: string) {
    void executar(categoria, provedor, 'testar', async () => {
      const pedido = await testarIntegracao(api, categoria, provedor);
      const pendente = { categoria, provedor, antes: pedido.testadaEm, esgotado: false };
      setTeste(pendente);
      try {
        await aguardarTeste(pendente);
      } catch (falha) {
        // A releitura falhou: o teste segue no worker; a pessoa atualiza depois.
        setTeste({ ...pendente, esgotado: true });
        throw falha;
      }
    });
  }

  function atualizarTeste(pendente: TestePendente) {
    void executar(pendente.categoria, pendente.provedor, 'atualizar', async () => {
      const agora = buscar(await recarregar(), pendente.categoria, pendente.provedor);
      if (testeConcluido({ testadaEm: pendente.antes }, agora)) {
        anunciarTeste(pendente.categoria, agora!);
      } else if (!agora) {
        setTeste(null);
      }
      // Sem resultado ainda: o aviso com "Atualizar" continua.
    });
  }

  /** Esquece o teste pendente do cartão (a conexão mudou). */
  function esquecerTeste(categoria: CategoriaIntegracao, provedor: string) {
    setTeste((t) => (t?.categoria === categoria && t.provedor === provedor ? null : t));
  }

  function conectar(
    categoria: CategoriaIntegracao,
    provedor: string,
    corpo: ConectarIntegracaoCorpo,
  ) {
    return executar(categoria, provedor, 'conectar', async () => {
      if (categoria === 'pagamento') {
        await conectarIntegracao(api, 'pagamento', provedor as ProvedorPagamentoNome, corpo);
      } else {
        await conectarIntegracao(api, 'frete', 'falso', corpo);
      }
      await recarregar();
      setFormulario(null);
      esquecerTeste(categoria, provedor);
      setResultado({
        tipo: 'sucesso',
        mensagem: `${nomeProvedor(categoria, provedor)} conectado. Agora teste a conexão.`,
      });
    });
  }

  /** Segue para o Melhor Envio nesta aba (a loja escolhida continua no sessionStorage). */
  function autorizar(ambiente: AmbienteIntegracao) {
    return executar('frete', 'melhor_envio', 'conectar', async () => {
      const { url } = await autorizarFrete(api, ambiente);
      window.location.assign(url);
      // A página sai: o botão fica ocupado até lá.
      await new Promise<never>(() => undefined);
    });
  }

  function ativar(categoria: CategoriaIntegracao, provedor: string) {
    void executar(categoria, provedor, 'ativar', async () => {
      await ativarIntegracao(api, categoria, provedor);
      await recarregar();
      setResultado({
        tipo: 'sucesso',
        mensagem: `${nomeProvedor(categoria, provedor)} ativado. ${TEXTOS[categoria].ativado}`,
      });
    });
  }

  function desativar(categoria: CategoriaIntegracao, provedor: string) {
    const nome = nomeProvedor(categoria, provedor);
    if (!window.confirm(`Desativar ${nome}? ${TEXTOS[categoria].desativar}`)) return;
    void executar(categoria, provedor, 'desativar', async () => {
      await desativarIntegracao(api, categoria, provedor);
      await recarregar();
      setResultado({ tipo: 'alerta', mensagem: `${nome} desativado.` });
    });
  }

  function desconectar() {
    const confirmado = window.confirm(
      'Desconectar o Melhor Envio? A autorização guardada aqui é apagada e ele deixa de ser usado pela loja. Para usá-lo de novo, será preciso conectar e autorizar outra vez. Na sua conta do Melhor Envio nada muda: para cancelar o acesso da loja por lá, remova a autorização no próprio Melhor Envio.',
    );
    if (!confirmado) return;
    void executar('frete', 'melhor_envio', 'desconectar', async () => {
      await desconectarFrete(api);
      await recarregar();
      esquecerTeste('frete', 'melhor_envio');
      setResultado({ tipo: 'alerta', mensagem: 'Melhor Envio desconectado.' });
    });
  }

  function salvarMetodos(provedor: string, metodos: MetodoPagamento[]) {
    void executar('pagamento', provedor, 'metodos', async () => {
      const integracao = await alterarMetodos(api, provedor, metodos);
      await recarregar();
      const lista = integracao.metodos.map((m) => ROTULO_FORMA_PAGAMENTO[m]).join(' e ');
      setResultado({
        tipo: 'sucesso',
        mensagem: integracao.ativa
          ? `Formas de pagamento salvas. A loja aceita: ${lista}.`
          : `Formas de pagamento salvas (${lista}). Valem quando ${nomeProvedor('pagamento', provedor)} estiver ativo.`,
      });
    });
  }

  if (erroCarga) return <Aviso tipo="erro">{erroCarga}</Aviso>;
  if (!dados) return <Carregando />;

  const semRemetente = envio.tipo === 'pronta' && envio.dados.remetente === null;
  const pagamentoAtivo = integracoesDaCategoria(dados, 'pagamento').some((i) => i.ativa);
  const freteAtivo = integracoesDaCategoria(dados, 'frete').some((i) => i.ativa);

  /** Cartões de uma categoria: os disponíveis, e depois os já ligados que não valem mais. */
  function cartoes(categoria: CategoriaIntegracao, disponiveis: readonly string[]) {
    const integracoes = integracoesDaCategoria(dados!, categoria);
    const valem = new Set(disponiveis);
    const provedores = [
      ...disponiveis,
      ...integracoes.filter((i) => !valem.has(i.provedor)).map((i) => i.provedor),
    ];
    if (provedores.length === 0) return <p>Nenhum provedor disponível.</p>;
    const ativa = integracoes.find((i) => i.ativa);
    return (
      <ul className="cartoes integracoes-lista">
        {provedores.map((provedor) => {
          const chave = chaveIntegracao(categoria, provedor);
          const descricao = valem.has(provedor) ? descricaoProvedor(categoria, provedor) : null;
          const ehMelhorEnvio = categoria === 'frete' && provedor === 'melhor_envio';
          return (
            <CartaoIntegracao
              key={chave}
              categoria={categoria}
              provedor={provedor}
              descricao={descricao}
              integracao={integracoes.find((i) => i.provedor === provedor)}
              testando={teste?.categoria === categoria && teste.provedor === provedor}
              outraAtiva={ativa && ativa.provedor !== provedor ? ativa.provedor : null}
              ocupado={ocupado}
              formularioAberto={formulario === chave}
              faltaRemetente={ehMelhorEnvio && semRemetente}
              aoAbrirFormulario={() => {
                setResultado(null);
                setFormulario(chave);
              }}
              aoFecharFormulario={() => setFormulario(null)}
              aoConectar={(corpo) => conectar(categoria, provedor, corpo)}
              aoAutorizar={ehMelhorEnvio ? autorizar : undefined}
              aoTestar={() => testar(categoria, provedor)}
              aoAtivar={() => ativar(categoria, provedor)}
              aoDesativar={() => desativar(categoria, provedor)}
              aoDesconectar={ehMelhorEnvio ? desconectar : undefined}
              aoSalvarMetodos={
                categoria === 'pagamento'
                  ? (metodos) => salvarMetodos(provedor, metodos)
                  : undefined
              }
            />
          );
        })}
      </ul>
    );
  }

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Integrações</h1>
      </div>
      {!pagamentoAtivo ? (
        <Aviso tipo="alerta" titulo="Sua loja não aceita pagamentos.">
          <p>
            Conecte, teste e ative um provedor de pagamento para os clientes conseguirem finalizar a
            compra.
          </p>
        </Aviso>
      ) : null}
      {!freteAtivo ? (
        <Aviso tipo="alerta" titulo="Sua loja não calcula o frete.">
          <p>
            Sem um provedor de frete ativo, os clientes não conseguem finalizar a compra. Conecte,
            teste e ative um na seção Frete.
          </p>
        </Aviso>
      ) : null}
      <div aria-live="polite">
        {resultado ? <Aviso tipo={resultado.tipo}>{resultado.mensagem}</Aviso> : null}
        {teste?.esgotado ? (
          <Aviso tipo="alerta">
            <p>O teste ainda está rodando; atualize em instantes.</p>
            <Botao
              ocupado={ocupado?.acao === 'atualizar'}
              disabled={ocupado !== null}
              onClick={() => atualizarTeste(teste)}
            >
              Atualizar
            </Botao>
          </Aviso>
        ) : null}
      </div>
      <section className="secao" aria-labelledby="titulo-pagamento">
        <h2 id="titulo-pagamento">Pagamento</h2>
        <p className="dica">
          O dinheiro das vendas vai direto para a conta da loja no provedor. Só um provedor fica
          ativo por vez.
        </p>
        {cartoes('pagamento', dados.provedoresPagamento)}
      </section>
      <section className="secao" aria-labelledby="titulo-frete">
        <h2 id="titulo-frete">Frete</h2>
        <p className="dica">
          Calcula o frete no checkout e, depois, gera as etiquetas. Só um provedor fica ativo por
          vez.
        </p>
        {cartoes('frete', dados.provedoresFrete)}
      </section>
      <DadosEnvio
        api={api}
        carga={envio}
        aoTentarDeNovo={carregarEnvio}
        aoSalvar={(salvos: FreteLojaResposta) => setEnvio({ tipo: 'pronta', dados: salvos })}
      />
    </>
  );
}
