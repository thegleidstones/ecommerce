'use client';

import type {
  AmbienteIntegracao,
  ConectarIntegracaoCorpo,
  IntegracaoResposta,
  ListaIntegracoesResposta,
  MetodoPagamento,
  ProvedorPagamentoNome,
} from '@ecommerce/contratos';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { clienteDaLoja, ErroApi, mensagemDeErro } from '../../../lib/api';
import { formatarDataHora } from '../../../lib/formatos';
import {
  alterarMetodos,
  ativarIntegracao,
  conectarIntegracao,
  CREDENCIAIS_PROVEDOR,
  desativarIntegracao,
  type DescricaoProvedor,
  listarIntegracoes,
  mensagemConflitoIntegracao,
  mensagemErroConexao,
  metodosMudaram,
  nomeProvedor,
  ordenarMetodos,
  ROTULO_FORMA_PAGAMENTO,
  type SituacaoIntegracao,
  situacaoIntegracao,
  testarIntegracao,
  testeConcluido,
} from '../../../lib/integracoes';
import { useSessao } from '../../../lib/sessao';
import { ROTULO_AMBIENTE_INTEGRACAO, ROTULO_STATUS_CONEXAO } from '../../../lib/textos';

/** Intervalo e prazo da espera pelo resultado do teste (roda no worker). */
const INTERVALO_TESTE_MS = 2_000;
const PRAZO_TESTE_MS = 30_000;

const SELO_SITUACAO: Record<SituacaoIntegracao, { rotulo: string; classe: string }> = {
  desconectada: { rotulo: 'Não conectada', classe: 'etiqueta' },
  nao_testada: { rotulo: 'Falta testar', classe: 'etiqueta etiqueta-alerta' },
  testando: { rotulo: 'Testando…', classe: 'etiqueta' },
  falhou: { rotulo: 'Teste falhou', classe: 'etiqueta etiqueta-alerta' },
  pronta: { rotulo: 'Pronta para ativar', classe: 'etiqueta' },
  ativa: { rotulo: 'Ativa', classe: 'etiqueta etiqueta-sucesso' },
  ativa_com_aviso: { rotulo: 'Ativa, último teste falhou', classe: 'etiqueta etiqueta-alerta' },
};

type Resultado = { tipo: 'sucesso' | 'erro' | 'alerta'; mensagem: string };

/** Teste pedido e ainda sem resultado: `testadaEm` no momento do pedido. */
type TestePendente = { provedor: string; antes: string | null; esgotado: boolean };

type Acao = 'conectar' | 'testar' | 'ativar' | 'desativar' | 'atualizar' | 'metodos';

const esperar = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

/** Tela Integrações (etapa 5, fatia 2): só o dono (a API confere de novo). */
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
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [ocupado, setOcupado] = useState<{ provedor: string; acao: Acao } | null>(null);
  const [teste, setTeste] = useState<TestePendente | null>(null);
  const [formulario, setFormulario] = useState<ProvedorPagamentoNome | null>(null);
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

  useEffect(() => {
    recarregar().catch((falha: unknown) => setErroCarga(mensagemDeErro(falha)));
  }, [recarregar]);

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

  async function executar(provedor: string, acao: Acao, tarefa: () => Promise<void>) {
    setResultado(null);
    setOcupado({ provedor, acao });
    try {
      await tarefa();
    } catch (falha) {
      await tratarFalha(falha);
    } finally {
      if (montada.current) setOcupado(null);
    }
  }

  /** Mostra o resultado do teste que terminou. */
  function anunciarTeste(provedor: string, integracao: IntegracaoResposta) {
    setTeste(null);
    const nome = nomeProvedor(provedor);
    if (integracao.statusConexao === 'ok') {
      setResultado({
        tipo: 'sucesso',
        mensagem: integracao.ativa
          ? `Conexão com ${nome} confirmada.`
          : `Conexão com ${nome} confirmada. Ative para começar a receber.`,
      });
    } else {
      setResultado({
        tipo: 'erro',
        mensagem: `O teste com ${nome} falhou: ${mensagemErroConexao(integracao.erroCodigo ?? 'erro_desconhecido')}`,
      });
    }
  }

  /** Relê a lista a cada 2 s até o resultado chegar ou o prazo passar. */
  async function aguardarTeste(provedor: string, antes: string | null) {
    const limite = Date.now() + PRAZO_TESTE_MS;
    while (Date.now() < limite) {
      await esperar(INTERVALO_TESTE_MS);
      if (!montada.current) return;
      const lista = await recarregar();
      const agora = lista.integracoes.find((i) => i.provedor === provedor);
      if (testeConcluido({ testadaEm: antes }, agora)) {
        anunciarTeste(provedor, agora!);
        return;
      }
    }
    setTeste({ provedor, antes, esgotado: true });
  }

  function testar(provedor: string) {
    void executar(provedor, 'testar', async () => {
      const pedido = await testarIntegracao(api, provedor);
      setTeste({ provedor, antes: pedido.testadaEm, esgotado: false });
      try {
        await aguardarTeste(provedor, pedido.testadaEm);
      } catch (falha) {
        // A releitura falhou: o teste segue no worker; a pessoa atualiza depois.
        setTeste({ provedor, antes: pedido.testadaEm, esgotado: true });
        throw falha;
      }
    });
  }

  function atualizarTeste(pendente: TestePendente) {
    void executar(pendente.provedor, 'atualizar', async () => {
      const lista = await recarregar();
      const agora = lista.integracoes.find((i) => i.provedor === pendente.provedor);
      if (testeConcluido({ testadaEm: pendente.antes }, agora)) {
        anunciarTeste(pendente.provedor, agora!);
      } else if (!agora) {
        setTeste(null);
      }
      // Sem resultado ainda: o aviso com "Atualizar" continua.
    });
  }

  function conectar(provedor: ProvedorPagamentoNome, corpo: ConectarIntegracaoCorpo) {
    return executar(provedor, 'conectar', async () => {
      await conectarIntegracao(api, provedor, corpo);
      await recarregar();
      setFormulario(null);
      setTeste((t) => (t?.provedor === provedor ? null : t));
      setResultado({
        tipo: 'sucesso',
        mensagem: `${nomeProvedor(provedor)} conectado. Agora teste a conexão.`,
      });
    });
  }

  function ativar(provedor: string) {
    void executar(provedor, 'ativar', async () => {
      await ativarIntegracao(api, provedor);
      await recarregar();
      setResultado({
        tipo: 'sucesso',
        mensagem: `${nomeProvedor(provedor)} ativado. A loja já aceita pagamentos por ele.`,
      });
    });
  }

  function desativar(provedor: string) {
    const confirmado = window.confirm(
      `Desativar ${nomeProvedor(provedor)}? Sem um provedor ativo, a loja para de aceitar pagamentos.`,
    );
    if (!confirmado) return;
    void executar(provedor, 'desativar', async () => {
      await desativarIntegracao(api, provedor);
      await recarregar();
      setResultado({ tipo: 'alerta', mensagem: `${nomeProvedor(provedor)} desativado.` });
    });
  }

  function salvarMetodos(provedor: string, metodos: MetodoPagamento[]) {
    void executar(provedor, 'metodos', async () => {
      const integracao = await alterarMetodos(api, provedor, metodos);
      await recarregar();
      const lista = integracao.metodos.map((m) => ROTULO_FORMA_PAGAMENTO[m]).join(' e ');
      setResultado({
        tipo: 'sucesso',
        mensagem: integracao.ativa
          ? `Formas de pagamento salvas. A loja aceita: ${lista}.`
          : `Formas de pagamento salvas (${lista}). Valem quando ${nomeProvedor(provedor)} estiver ativo.`,
      });
    });
  }

  if (erroCarga) return <Aviso tipo="erro">{erroCarga}</Aviso>;
  if (!dados) return <Carregando />;

  const disponiveis = new Set<string>(dados.provedoresPagamento);
  // Os disponíveis, e depois os já ligados que não valem mais (só leitura).
  const provedores: string[] = [
    ...dados.provedoresPagamento,
    ...dados.integracoes
      .filter((i) => i.categoria === 'pagamento' && !disponiveis.has(i.provedor))
      .map((i) => i.provedor),
  ];
  const ativa = dados.integracoes.find((i) => i.categoria === 'pagamento' && i.ativa);

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Integrações</h1>
      </div>
      {!ativa ? (
        <Aviso tipo="alerta" titulo="Sua loja não aceita pagamentos.">
          <p>
            Conecte, teste e ative um provedor de pagamento para os clientes conseguirem finalizar a
            compra.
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
        {provedores.length === 0 ? (
          <p>Nenhum provedor de pagamento disponível.</p>
        ) : (
          <ul className="cartoes integracoes-lista">
            {provedores.map((provedor) => {
              const integracao = dados.integracoes.find(
                (i) => i.categoria === 'pagamento' && i.provedor === provedor,
              );
              const descricao = disponiveis.has(provedor)
                ? CREDENCIAIS_PROVEDOR[provedor as ProvedorPagamentoNome]
                : null;
              return (
                <CartaoIntegracao
                  key={provedor}
                  provedor={provedor}
                  descricao={descricao}
                  integracao={integracao}
                  testando={teste?.provedor === provedor}
                  outraAtiva={ativa && ativa.provedor !== provedor ? ativa.provedor : null}
                  ocupado={ocupado}
                  formularioAberto={formulario === provedor}
                  aoAbrirFormulario={() => {
                    setResultado(null);
                    setFormulario(provedor as ProvedorPagamentoNome);
                  }}
                  aoFecharFormulario={() => setFormulario(null)}
                  aoConectar={(corpo) => conectar(provedor as ProvedorPagamentoNome, corpo)}
                  aoTestar={() => testar(provedor)}
                  aoAtivar={() => ativar(provedor)}
                  aoDesativar={() => desativar(provedor)}
                  aoSalvarMetodos={(metodos) => salvarMetodos(provedor, metodos)}
                />
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

interface PropsCartao {
  provedor: string;
  /** null: provedor que não está mais disponível (só leitura). */
  descricao: DescricaoProvedor | null;
  integracao: IntegracaoResposta | undefined;
  testando: boolean;
  outraAtiva: string | null;
  ocupado: { provedor: string; acao: Acao } | null;
  formularioAberto: boolean;
  aoAbrirFormulario: () => void;
  aoFecharFormulario: () => void;
  aoConectar: (corpo: ConectarIntegracaoCorpo) => Promise<void>;
  aoTestar: () => void;
  aoAtivar: () => void;
  aoDesativar: () => void;
  aoSalvarMetodos: (metodos: MetodoPagamento[]) => void;
}

function CartaoIntegracao({
  provedor,
  descricao,
  integracao,
  testando,
  outraAtiva,
  ocupado,
  formularioAberto,
  aoAbrirFormulario,
  aoFecharFormulario,
  aoConectar,
  aoTestar,
  aoAtivar,
  aoDesativar,
  aoSalvarMetodos,
}: PropsCartao) {
  const situacao = situacaoIntegracao(integracao, testando);
  const selo = SELO_SITUACAO[situacao];
  const nome = nomeProvedor(provedor);
  const idTitulo = `integracao-${provedor}`;
  const travado = ocupado !== null;
  const ocupadoCom = (acao: Acao) => ocupado?.provedor === provedor && ocupado.acao === acao;
  const ativaAgora = situacao === 'ativa' || situacao === 'ativa_com_aviso';

  return (
    <li className="cartao integracao" aria-labelledby={idTitulo}>
      <div className="integracao-topo">
        <h3 id={idTitulo}>{nome}</h3>
        <span className={selo.classe}>{selo.rotulo}</span>
      </div>
      {descricao ? (
        <p className="dica">{descricao.descricao}</p>
      ) : (
        <p className="dica">Este provedor não está mais disponível para esta loja.</p>
      )}
      {integracao ? (
        <dl>
          <dt>Ambiente</dt>
          <dd>{ROTULO_AMBIENTE_INTEGRACAO[integracao.ambiente]}</dd>
          <dt>Conexão</dt>
          <dd>{testando ? 'Testando…' : ROTULO_STATUS_CONEXAO[integracao.statusConexao]}</dd>
          {integracao.credencialDica ? (
            <>
              <dt>Credencial</dt>
              <dd>{integracao.credencialDica}</dd>
            </>
          ) : null}
          <dt>Testado em</dt>
          <dd>{integracao.testadaEm ? formatarDataHora(integracao.testadaEm) : 'Nunca'}</dd>
        </dl>
      ) : null}
      {integracao?.statusConexao === 'falhou' && integracao.erroCodigo && !testando ? (
        <Aviso tipo="erro">{mensagemErroConexao(integracao.erroCodigo)}</Aviso>
      ) : null}

      {descricao && integracao && !formularioAberto && integracao.metodosSuportados.length > 0 ? (
        <FormasPagamento
          // Remonta quando as salvas mudam (depois de salvar ou recarregar).
          key={integracao.metodos.join(',')}
          provedor={provedor}
          descricao={descricao}
          integracao={integracao}
          salvando={ocupadoCom('metodos')}
          travado={travado}
          aoSalvar={aoSalvarMetodos}
        />
      ) : null}

      {descricao && formularioAberto ? (
        <FormularioConexao
          provedor={provedor}
          descricao={descricao}
          integracao={integracao}
          enviando={ocupadoCom('conectar')}
          travado={travado}
          aoEnviar={aoConectar}
          aoCancelar={aoFecharFormulario}
        />
      ) : null}

      {descricao && !formularioAberto ? (
        <div className="linha integracao-acoes">
          {situacao === 'desconectada' ? (
            <Botao variante="primario" disabled={travado} onClick={aoAbrirFormulario}>
              Conectar
            </Botao>
          ) : null}
          {integracao && descricao.campos.length > 0 ? (
            <Botao disabled={travado} onClick={aoAbrirFormulario}>
              Trocar credenciais
            </Botao>
          ) : null}
          {integracao ? (
            <Botao
              variante={
                situacao === 'nao_testada' || situacao === 'falhou' ? 'primario' : undefined
              }
              ocupado={ocupadoCom('testar')}
              disabled={travado}
              onClick={aoTestar}
            >
              {testando ? 'Testando…' : 'Testar conexão'}
            </Botao>
          ) : null}
          {situacao === 'pronta' ? (
            <Botao
              variante="primario"
              ocupado={ocupadoCom('ativar')}
              disabled={travado}
              onClick={aoAtivar}
            >
              Ativar
            </Botao>
          ) : null}
          {ativaAgora ? (
            <Botao
              variante="perigo"
              ocupado={ocupadoCom('desativar')}
              disabled={travado}
              onClick={aoDesativar}
            >
              Desativar
            </Botao>
          ) : null}
        </div>
      ) : null}
      {situacao === 'pronta' && outraAtiva && !formularioAberto ? (
        <p className="dica">Ativar substitui {nomeProvedor(outraAtiva)}, o provedor ativo hoje.</p>
      ) : null}
    </li>
  );
}

interface PropsFormas {
  provedor: string;
  descricao: DescricaoProvedor;
  integracao: IntegracaoResposta;
  salvando: boolean;
  travado: boolean;
  aoSalvar: (metodos: MetodoPagamento[]) => void;
}

/**
 * Formas de pagamento aceitas (etapa 5, fatia 4b): só as que o provedor suporta. Pelo menos uma
 * fica marcada (a última não desmarca; a API também recusa lista vazia). Vale na hora no checkout.
 */
function FormasPagamento({
  provedor,
  descricao,
  integracao,
  salvando,
  travado,
  aoSalvar,
}: PropsFormas) {
  const [marcados, setMarcados] = useState<MetodoPagamento[]>(() =>
    ordenarMetodos(integracao.metodos),
  );
  const mudou = metodosMudaram(integracao.metodos, marcados);

  function alternar(metodo: MetodoPagamento, marcar: boolean) {
    setMarcados((atuais) =>
      ordenarMetodos(marcar ? [...atuais, metodo] : atuais.filter((m) => m !== metodo)),
    );
  }

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (marcados.length === 0 || !mudou) return;
    aoSalvar(marcados);
  }

  return (
    <form className="pilha integracao-metodos" onSubmit={enviar}>
      <fieldset className="grupo">
        <legend>Formas de pagamento aceitas</legend>
        {ordenarMetodos(integracao.metodosSuportados).map((metodo) => {
          const marcado = marcados.includes(metodo);
          const ultima = marcado && marcados.length === 1;
          return (
            <label key={metodo} className="caixa">
              <input
                type="checkbox"
                name={`metodo-${provedor}`}
                value={metodo}
                checked={marcado}
                disabled={travado || ultima}
                title={ultima ? 'Pelo menos uma forma de pagamento fica marcada.' : undefined}
                onChange={(e) => alternar(metodo, e.target.checked)}
              />
              {ROTULO_FORMA_PAGAMENTO[metodo]}
            </label>
          );
        })}
        {marcados.length === 1 ? (
          <p className="dica">Pelo menos uma forma de pagamento fica marcada.</p>
        ) : null}
        {descricao.avisoCartao && integracao.metodosSuportados.includes('cartao') ? (
          <p className="dica">{descricao.avisoCartao}</p>
        ) : null}
      </fieldset>
      <div className="linha">
        <Botao type="submit" ocupado={salvando} disabled={travado || !mudou}>
          Salvar formas de pagamento
        </Botao>
      </div>
    </form>
  );
}

interface PropsFormulario {
  provedor: string;
  descricao: DescricaoProvedor;
  integracao: IntegracaoResposta | undefined;
  enviando: boolean;
  travado: boolean;
  aoEnviar: (corpo: ConectarIntegracaoCorpo) => Promise<void>;
  aoCancelar: () => void;
}

/**
 * Conectar ou trocar as credenciais. Os valores ficam só neste formulário (nunca em estado
 * persistido) e são limpos depois de enviar.
 */
function FormularioConexao({
  provedor,
  descricao,
  integracao,
  enviando,
  travado,
  aoEnviar,
  aoCancelar,
}: PropsFormulario) {
  const [ambiente, setAmbiente] = useState<AmbienteIntegracao>(
    integracao?.ambiente ?? descricao.ambientes[0] ?? 'sandbox',
  );
  const [valores, setValores] = useState<Record<string, string>>({});
  const temCampos = descricao.campos.length > 0;

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (
      integracao?.ativa &&
      !window.confirm(
        `Trocar as credenciais desativa ${descricao.nome} até um novo teste e uma nova ativação. Continuar?`,
      )
    ) {
      return;
    }
    const credenciais = temCampos ? { ...valores } : undefined;
    setValores({});
    await aoEnviar(credenciais ? { ambiente, credenciais } : { ambiente });
  }

  return (
    <form className="pilha integracao-formulario" onSubmit={(e) => void enviar(e)}>
      {integracao ? (
        <Aviso tipo="alerta">Trocar as credenciais desativa a integração e exige novo teste.</Aviso>
      ) : null}
      {!temCampos ? <p>Este provedor não pede credenciais. Confirme para conectar.</p> : null}
      {descricao.ambientes.length > 1 ? (
        <Campo id={`ambiente-${provedor}`} rotulo="Ambiente">
          {(atributos) => (
            <select
              {...atributos}
              value={ambiente}
              onChange={(e) => setAmbiente(e.target.value as AmbienteIntegracao)}
            >
              {descricao.ambientes.map((a) => (
                <option key={a} value={a}>
                  {ROTULO_AMBIENTE_INTEGRACAO[a]}
                </option>
              ))}
            </select>
          )}
        </Campo>
      ) : null}
      {descricao.campos.map((campo) => (
        <Campo
          key={campo.chave}
          id={`credencial-${provedor}-${campo.chave}`}
          rotulo={campo.rotulo}
          dica={campo.dica}
        >
          {(atributos) => (
            <input
              {...atributos}
              type="password"
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              spellCheck={false}
              required
              value={valores[campo.chave] ?? ''}
              onChange={(e) => setValores((v) => ({ ...v, [campo.chave]: e.target.value }))}
            />
          )}
        </Campo>
      ))}
      <div className="linha">
        <Botao type="submit" variante="primario" ocupado={enviando} disabled={travado}>
          {integracao ? 'Salvar credenciais' : 'Confirmar conexão'}
        </Botao>
        <Botao variante="discreto" disabled={enviando} onClick={aoCancelar}>
          Cancelar
        </Botao>
      </div>
    </form>
  );
}
