'use client';

import type {
  AmbienteIntegracao,
  CategoriaIntegracao,
  ConectarIntegracaoCorpo,
  IntegracaoPagamentoResposta,
  IntegracaoResposta,
  MetodoPagamento,
} from '@ecommerce/contratos';
import { type FormEvent, useState } from 'react';
import { Aviso } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { formatarDataHora } from '../../../lib/formatos';
import {
  type DescricaoProvedor,
  mensagemErroConexao,
  metodosMudaram,
  nomeProvedor,
  ordenarMetodos,
  ROTULO_FORMA_PAGAMENTO,
  type SituacaoIntegracao,
  situacaoIntegracao,
} from '../../../lib/integracoes';
import { useSessao } from '../../../lib/sessao';
import { ROTULO_AMBIENTE_INTEGRACAO, ROTULO_STATUS_CONEXAO } from '../../../lib/textos';

const SELO_SITUACAO: Record<SituacaoIntegracao, { rotulo: string; classe: string }> = {
  desconectada: { rotulo: 'Não conectada', classe: 'etiqueta' },
  nao_testada: { rotulo: 'Falta testar', classe: 'etiqueta etiqueta-alerta' },
  testando: { rotulo: 'Testando…', classe: 'etiqueta' },
  falhou: { rotulo: 'Teste falhou', classe: 'etiqueta etiqueta-alerta' },
  reautorizar: { rotulo: 'Conecte de novo', classe: 'etiqueta etiqueta-alerta' },
  pronta: { rotulo: 'Pronta para ativar', classe: 'etiqueta' },
  ativa: { rotulo: 'Ativa', classe: 'etiqueta etiqueta-sucesso' },
  ativa_com_aviso: { rotulo: 'Ativa, último teste falhou', classe: 'etiqueta etiqueta-alerta' },
};

export type Acao =
  'conectar' | 'testar' | 'ativar' | 'desativar' | 'desconectar' | 'atualizar' | 'metodos';

/** Ação em andamento: `chave` é categoria e provedor (o falso existe nas duas). */
export type Ocupado = { chave: string; acao: Acao } | null;

export const chaveIntegracao = (categoria: CategoriaIntegracao, provedor: string) =>
  `${categoria}/${provedor}`;

interface PropsCartao {
  categoria: CategoriaIntegracao;
  provedor: string;
  /** null: provedor que não está mais disponível (só leitura). */
  descricao: DescricaoProvedor | null;
  integracao: IntegracaoResposta | undefined;
  testando: boolean;
  outraAtiva: string | null;
  ocupado: Ocupado;
  formularioAberto: boolean;
  /** Frete que exige remetente, sem os dados de envio salvos. */
  faltaRemetente?: boolean;
  aoAbrirFormulario: () => void;
  aoFecharFormulario: () => void;
  /** Formulário de credenciais (ou confirmação, sem credenciais). */
  aoConectar: (corpo: ConectarIntegracaoCorpo) => Promise<void>;
  /** Provedor por autorização: leva à página dele. */
  aoAutorizar?: (ambiente: AmbienteIntegracao) => Promise<void>;
  aoTestar: () => void;
  aoAtivar: () => void;
  aoDesativar: () => void;
  aoDesconectar?: () => void;
  aoSalvarMetodos?: (metodos: MetodoPagamento[]) => void;
}

export function CartaoIntegracao({
  categoria,
  provedor,
  descricao,
  integracao,
  testando,
  outraAtiva,
  ocupado,
  formularioAberto,
  faltaRemetente = false,
  aoAbrirFormulario,
  aoFecharFormulario,
  aoConectar,
  aoAutorizar,
  aoTestar,
  aoAtivar,
  aoDesativar,
  aoDesconectar,
  aoSalvarMetodos,
}: PropsCartao) {
  const situacao = situacaoIntegracao(integracao, testando);
  const selo = SELO_SITUACAO[situacao];
  const nome = nomeProvedor(categoria, provedor);
  const chave = chaveIntegracao(categoria, provedor);
  const idTitulo = `integracao-${categoria}-${provedor}`;
  const travado = ocupado !== null;
  const ocupadoCom = (acao: Acao) => ocupado?.chave === chave && ocupado.acao === acao;
  const ativaAgora = situacao === 'ativa' || situacao === 'ativa_com_aviso';
  const conectada = situacao !== 'desconectada';
  const porAutorizacao = descricao?.porAutorizacao === true;
  // Desconectar só apaga o que a loja guarda; vale também no cartão só de leitura.
  const podeDesconectar = aoDesconectar !== undefined && integracao?.configurada === true;
  const pagamento = integracao?.categoria === 'pagamento' ? integracao : undefined;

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
      {integracao && conectada ? (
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
      {conectada && integracao?.statusConexao === 'falhou' && integracao.erroCodigo && !testando ? (
        <Aviso tipo="erro">{mensagemErroConexao(integracao.erroCodigo, categoria)}</Aviso>
      ) : null}

      {descricao &&
      pagamento &&
      aoSalvarMetodos &&
      !formularioAberto &&
      pagamento.metodosSuportados.length > 0 ? (
        <FormasPagamento
          // Remonta quando as salvas mudam (depois de salvar ou recarregar).
          key={pagamento.metodos.join(',')}
          provedor={provedor}
          descricao={descricao}
          integracao={pagamento}
          salvando={ocupadoCom('metodos')}
          travado={travado}
          aoSalvar={aoSalvarMetodos}
        />
      ) : null}

      {descricao && formularioAberto && porAutorizacao && aoAutorizar ? (
        <FormularioAutorizacao
          provedor={provedor}
          descricao={descricao}
          integracao={conectada ? integracao : undefined}
          enviando={ocupadoCom('conectar')}
          travado={travado}
          aoEnviar={aoAutorizar}
          aoCancelar={aoFecharFormulario}
        />
      ) : null}
      {descricao && formularioAberto && !porAutorizacao ? (
        <FormularioConexao
          provedor={provedor}
          categoria={categoria}
          descricao={descricao}
          integracao={integracao}
          enviando={ocupadoCom('conectar')}
          travado={travado}
          aoEnviar={aoConectar}
          aoCancelar={aoFecharFormulario}
        />
      ) : null}

      {!formularioAberto && (descricao || podeDesconectar) ? (
        <div className="linha integracao-acoes">
          {descricao && situacao === 'desconectada' ? (
            <Botao variante="primario" disabled={travado} onClick={aoAbrirFormulario}>
              Conectar
            </Botao>
          ) : null}
          {descricao && conectada && porAutorizacao ? (
            <Botao
              variante={situacao === 'reautorizar' ? 'primario' : undefined}
              disabled={travado}
              onClick={aoAbrirFormulario}
            >
              Conectar de novo
            </Botao>
          ) : null}
          {descricao && integracao && descricao.campos.length > 0 ? (
            <Botao disabled={travado} onClick={aoAbrirFormulario}>
              Trocar credenciais
            </Botao>
          ) : null}
          {/* Com a autorização vencida, testar não resolve: só conectar de novo. */}
          {descricao && conectada && situacao !== 'reautorizar' ? (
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
          {descricao && situacao === 'pronta' ? (
            <Botao
              variante="primario"
              ocupado={ocupadoCom('ativar')}
              disabled={travado || faltaRemetente}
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
          {podeDesconectar ? (
            <Botao
              variante={ativaAgora ? 'discreto' : 'perigo'}
              ocupado={ocupadoCom('desconectar')}
              disabled={travado}
              onClick={aoDesconectar}
            >
              Desconectar
            </Botao>
          ) : null}
        </div>
      ) : null}
      {descricao && situacao === 'pronta' && !formularioAberto ? (
        <>
          {faltaRemetente ? (
            <p className="dica">
              Falta preencher os <a href="#titulo-dados-envio">dados de envio</a> da loja.
            </p>
          ) : null}
          {outraAtiva ? (
            <p className="dica">
              Ativar substitui {nomeProvedor(categoria, outraAtiva)}, o provedor ativo hoje.
            </p>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

interface PropsFormas {
  provedor: string;
  descricao: DescricaoProvedor;
  integracao: IntegracaoPagamentoResposta;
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

function SeletorAmbiente({
  id,
  ambientes,
  valor,
  aoMudar,
}: {
  id: string;
  ambientes: readonly AmbienteIntegracao[];
  valor: AmbienteIntegracao;
  aoMudar: (ambiente: AmbienteIntegracao) => void;
}) {
  return (
    <Campo id={id} rotulo="Ambiente">
      {(atributos) => (
        <select
          {...atributos}
          value={valor}
          onChange={(e) => aoMudar(e.target.value as AmbienteIntegracao)}
        >
          {ambientes.map((a) => (
            <option key={a} value={a}>
              {ROTULO_AMBIENTE_INTEGRACAO[a]}
            </option>
          ))}
        </select>
      )}
    </Campo>
  );
}

interface PropsFormulario {
  provedor: string;
  categoria: CategoriaIntegracao;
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
  categoria,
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
        <SeletorAmbiente
          id={`ambiente-${categoria}-${provedor}`}
          ambientes={descricao.ambientes}
          valor={ambiente}
          aoMudar={setAmbiente}
        />
      ) : null}
      {descricao.campos.map((campo) => (
        <Campo
          key={campo.chave}
          id={`credencial-${categoria}-${provedor}-${campo.chave}`}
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

interface PropsAutorizacao {
  provedor: string;
  descricao: DescricaoProvedor;
  /** A conexão atual, se houver (conectar de novo). */
  integracao: IntegracaoResposta | undefined;
  enviando: boolean;
  travado: boolean;
  aoEnviar: (ambiente: AmbienteIntegracao) => Promise<void>;
  aoCancelar: () => void;
}

/**
 * Conectar pela autorização (Melhor Envio, fatia 8b): escolhe o ambiente e segue para a página do
 * provedor, nesta mesma aba. A volta cai em /integracoes/melhor-envio/retorno.
 */
function FormularioAutorizacao({
  provedor,
  descricao,
  integracao,
  enviando,
  travado,
  aoEnviar,
  aoCancelar,
}: PropsAutorizacao) {
  const sessao = useSessao();
  const [ambiente, setAmbiente] = useState<AmbienteIntegracao>(
    integracao?.ambiente ?? descricao.ambientes[0] ?? 'sandbox',
  );

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (
      integracao?.ativa &&
      !window.confirm(
        `Conectar de novo desativa ${descricao.nome} até um novo teste e uma nova ativação. Continuar?`,
      )
    ) {
      return;
    }
    await aoEnviar(ambiente);
  }

  return (
    <form className="pilha integracao-formulario" onSubmit={(e) => void enviar(e)}>
      {integracao ? (
        <Aviso tipo="alerta">
          Conectar de novo troca a autorização guardada, desativa a integração e exige novo teste.
        </Aviso>
      ) : null}
      {sessao.tipo === 'equipe' ? (
        <Aviso tipo="alerta" titulo="Confira a conta antes de autorizar.">
          <p>
            A autorização vale para a conta do {descricao.nome} aberta neste navegador, e ela
            precisa ser a do lojista. Com outra conta, os fretes da loja seriam comprados nela.
          </p>
        </Aviso>
      ) : null}
      <p>
        Você vai para o site do {descricao.nome}, entra na sua conta e autoriza a loja. Depois volta
        para cá sozinho.
      </p>
      {descricao.ambientes.length > 1 ? (
        <SeletorAmbiente
          id={`ambiente-frete-${provedor}`}
          ambientes={descricao.ambientes}
          valor={ambiente}
          aoMudar={setAmbiente}
        />
      ) : null}
      <div className="linha">
        <Botao type="submit" variante="primario" ocupado={enviando} disabled={travado}>
          Ir para o {descricao.nome}
        </Botao>
        <Botao variante="discreto" disabled={enviando} onClick={aoCancelar}>
          Cancelar
        </Botao>
      </div>
    </form>
  );
}
