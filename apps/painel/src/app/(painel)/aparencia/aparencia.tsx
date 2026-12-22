'use client';

import {
  type CategoriaResposta,
  type ImagemAparenciaResposta,
  listaCategoriasRespostaSchema,
  type Tema,
  type TemaPainelResposta,
  temaSchema,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Path, useFieldArray, useForm } from 'react-hook-form';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { BarraSalvar } from '../../../componentes/barra-salvar';
import { Botao } from '../../../componentes/botao';
import { lerFim } from '../../../lib/acesso-assistido';
import { clienteDaLoja, ErroApi, mensagemDeErro } from '../../../lib/api';
import {
  buscarTema,
  buscarVersaoTema,
  listarImagensAparencia,
  mesmoTema,
  type PendenciaImagem,
  pendenciasDoTema,
  publicarTema,
  restaurarVersaoTema,
  salvarRascunho,
  textoConfirmarRestaurar,
  textoImagensRemovidas,
} from '../../../lib/aparencia';
import { useSessao } from '../../../lib/sessao';
import '../../../lib/validacao';
import { classesFontes } from '../../fontes-tema';
import { type ModoPrevia, PreviaTema } from './previa-tema';
import { SecaoBanners } from './secao-banners';
import { SecaoCores } from './secao-cores';
import { SecaoEstilo } from './secao-estilo';
import { SecaoHistorico } from './secao-historico';
import { SecaoImagens } from './secao-imagens';
import type { ValoresTema } from './tipos';

type Aba = 'editar' | 'previa';

type Resultado =
  | { tipo: 'sucesso'; mensagem: string }
  | { tipo: 'erro'; mensagem: string; pendencias?: PendenciaImagem[] }
  | { tipo: 'conflito' };

function textoPendencia(p: PendenciaImagem): string {
  const onde = p.onde === 'logo' ? 'Logo' : `Banner ${p.onde.banner}`;
  const situacao = {
    ausente: 'a imagem foi excluída; escolha outra',
    enviando: 'o envio não terminou; envie de novo',
    processando: 'ainda em processamento; aguarde',
    falhou: 'o processamento falhou; troque a imagem',
  }[p.situacao];
  return `${onde}: ${situacao}.`;
}

export function Aparencia() {
  const { pode, loja } = useSessao();
  const podeEditar = pode('aparencia.editar');
  const api = useMemo(() => clienteDaLoja(loja.id), [loja.id]);
  const [dados, setDados] = useState<TemaPainelResposta | null>(null);
  const [imagens, setImagens] = useState<ImagemAparenciaResposta[]>([]);
  const [categorias, setCategorias] = useState<CategoriaResposta[]>([]);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [ocupado, setOcupado] = useState<'salvar' | 'publicar' | 'recarregar' | 'restaurar' | null>(
    null,
  );
  const [aba, setAba] = useState<Aba>('editar');
  const [modoPrevia, setModoPrevia] = useState<ModoPrevia>('rascunho');
  const [restaurando, setRestaurando] = useState<number | null>(null);
  // Sobe quando a lista do histórico precisa ser relida sem nova publicação.
  const [releituraHistorico, setReleituraHistorico] = useState(0);
  const refResultado = useRef<HTMLDivElement>(null);

  const formulario = useForm<ValoresTema, unknown, Tema>({
    resolver: zodResolver(temaSchema),
    mode: 'onTouched',
  });
  const banners = useFieldArray({ control: formulario.control, name: 'banners' });

  const recarregarImagens = useCallback(async () => {
    const lista = await listarImagensAparencia(api);
    setImagens(lista);
    return lista;
  }, [api]);

  const aplicarTema = useCallback(
    (novo: TemaPainelResposta) => {
      setDados(novo);
      formulario.reset(novo.rascunho);
    },
    [formulario],
  );

  const carregar = useCallback(async () => {
    const [tema] = await Promise.all([
      buscarTema(api),
      recarregarImagens(),
      // Só para os links dos banners: sem as categorias, a tela segue funcionando.
      api
        .requisitar('/painel/categorias', listaCategoriasRespostaSchema)
        .then((lista) => setCategorias(lista.itens))
        .catch(() => undefined),
    ]);
    aplicarTema(tema);
  }, [api, aplicarTema, recarregarImagens]);

  useEffect(() => {
    carregar().catch((falha: unknown) => setErroCarga(mensagemDeErro(falha)));
  }, [carregar]);

  const valores = formulario.watch();
  const alterado = dados !== null && !mesmoTema(valores, dados.rascunho);
  const mapaImagens = useMemo(() => new Map(imagens.map((i) => [i.id, i])), [imagens]);

  // Os botões ficam no rodapé: o resultado (no topo) é trazido à vista.
  useEffect(() => {
    if (resultado) refResultado.current?.scrollIntoView({ block: 'nearest' });
  }, [resultado]);

  // Aviso ao fechar ou recarregar a aba com mudanças não salvas.
  useEffect(() => {
    if (!alterado) return;
    // No fim do acesso assistido não há o que salvar: a pergunta só prenderia a pessoa na página.
    const avisar = (evento: BeforeUnloadEvent) => {
      if (!lerFim()) evento.preventDefault();
    };
    window.addEventListener('beforeunload', avisar);
    return () => window.removeEventListener('beforeunload', avisar);
  }, [alterado]);

  function tratarFalha(falha: unknown) {
    if (falha instanceof ErroApi && falha.status === 409) {
      setResultado({ tipo: 'conflito' });
      return;
    }
    if (falha instanceof ErroApi && falha.problemas.length > 0) {
      for (const problema of falha.problemas) {
        // O corpo do PUT é { tema, revisao }: os campos do formulário são os de dentro de "tema".
        const campo = problema.campo.replace(/^tema\./, '');
        if (campo && campo !== problema.campo) {
          formulario.setError(campo as Path<ValoresTema>, {
            type: 'api',
            message: problema.mensagem,
          });
        }
      }
    }
    setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
  }

  const salvar = formulario.handleSubmit(async (tema) => {
    if (!dados) return;
    setResultado(null);
    setOcupado('salvar');
    try {
      aplicarTema(await salvarRascunho(api, tema, dados.revisao));
      setResultado({ tipo: 'sucesso', mensagem: 'Rascunho salvo. A loja só muda ao publicar.' });
    } catch (falha) {
      tratarFalha(falha);
    } finally {
      setOcupado(null);
    }
  });

  const publicar = formulario.handleSubmit(async (tema) => {
    if (!dados) return;
    setResultado(null);
    setOcupado('publicar');
    try {
      let atual = dados;
      // Publica-se o rascunho salvo: salva antes o que está na tela (e o padrão, se nunca salvou).
      if (alterado || atual.revisao === 0) {
        atual = await salvarRascunho(api, tema, atual.revisao);
        aplicarTema(atual);
      }
      aplicarTema(await publicarTema(api, atual.revisao));
      setResultado({
        tipo: 'sucesso',
        mensagem: 'Tema publicado. A loja passa a mostrar a nova aparência em instantes.',
      });
    } catch (falha) {
      if (falha instanceof ErroApi && falha.status === 422) {
        const lista = await recarregarImagens().catch(() => imagens);
        setResultado({
          tipo: 'erro',
          mensagem: falha.message,
          pendencias: pendenciasDoTema(tema, lista),
        });
      } else {
        tratarFalha(falha);
      }
    } finally {
      setOcupado(null);
    }
  });

  // Conta os pedidos de "Ver": uma resposta atrasada não passa por cima de uma escolha mais nova.
  const pedidoPrevia = useRef(0);
  const mudarModoPrevia = useCallback((modo: ModoPrevia) => {
    pedidoPrevia.current += 1;
    setModoPrevia(modo);
  }, []);

  const verVersao = useCallback(
    async (versao: number): Promise<string | null> => {
      const pedido = ++pedidoPrevia.current;
      try {
        const resposta = await buscarVersaoTema(api, versao);
        if (pedido !== pedidoPrevia.current) return null;
        setModoPrevia({ versao: resposta });
        setAba('previa');
        // No celular a prévia toma o lugar do formulário: volta ao topo da página (no desktop a
        // prévia fica ao lado, já à vista).
        if (window.matchMedia('(max-width: 1099px)').matches) window.scrollTo({ top: 0 });
        return null;
      } catch (falha) {
        // A versão sumiu ou não pode mais ser lida: a lista mostra o estado de agora.
        if (falha instanceof ErroApi && (falha.status === 404 || falha.status === 422)) {
          setReleituraHistorico((n) => n + 1);
        }
        return mensagemDeErro(falha);
      }
    },
    [api],
  );

  async function restaurar(versao: number) {
    if (!podeEditar || !dados || ocupado) return;
    if (!window.confirm(textoConfirmarRestaurar(versao, alterado, dados.alteracoesPendentes))) {
      return;
    }
    setResultado(null);
    setOcupado('restaurar');
    setRestaurando(versao);
    try {
      const { imagensRemovidas, ...novo } = await restaurarVersaoTema(api, versao, dados.revisao);
      aplicarTema(novo);
      mudarModoPrevia('rascunho');
      setResultado({
        tipo: 'sucesso',
        mensagem: [
          `Versão ${versao} copiada para o rascunho. Publique para a loja mudar.`,
          textoImagensRemovidas(imagensRemovidas),
        ]
          .filter(Boolean)
          .join(' '),
      });
    } catch (falha) {
      if (falha instanceof ErroApi && (falha.status === 404 || falha.status === 422)) {
        // A versão sumiu ou não pode mais ser lida: a lista mostra o estado de agora.
        setResultado({ tipo: 'erro', mensagem: falha.message });
        setReleituraHistorico((n) => n + 1);
      } else {
        tratarFalha(falha);
      }
    } finally {
      setOcupado(null);
      setRestaurando(null);
    }
  }

  async function recarregarTudo() {
    setOcupado('recarregar');
    try {
      await carregar();
      setResultado(null);
    } catch (falha) {
      setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
    } finally {
      setOcupado(null);
    }
  }

  if (erroCarga && !dados) return <Aviso tipo="erro">{erroCarga}</Aviso>;
  if (!dados) return <Carregando />;

  const situacao = alterado
    ? 'Alterações não salvas'
    : dados.alteracoesPendentes
      ? 'Rascunho salvo, ainda não publicado'
      : dados.versao > 0
        ? `Publicado (versão ${dados.versao})`
        : 'Ainda não publicado: a loja usa o tema padrão';
  const precisaSalvar = alterado || dados.revisao === 0;

  return (
    <div className={classesFontes}>
      <div className="cabecalho-pagina">
        <h1>Aparência</h1>
        {dados.alteracoesPendentes || alterado ? (
          <span className="etiqueta etiqueta-alerta">Alterações não publicadas</span>
        ) : null}
      </div>
      {!podeEditar ? <Aviso>Seu papel nesta loja permite só consultar a aparência.</Aviso> : null}
      <div ref={refResultado}>
        {resultado?.tipo === 'conflito' ? (
          <Aviso tipo="alerta" titulo="O tema foi alterado por outra pessoa.">
            <p>Recarregue para ver a versão atual. As mudanças feitas aqui serão descartadas.</p>
            <Botao ocupado={ocupado === 'recarregar'} onClick={() => void recarregarTudo()}>
              Recarregar
            </Botao>
          </Aviso>
        ) : null}
        {resultado?.tipo === 'erro' ? (
          <Aviso tipo="erro">
            <p>{resultado.mensagem}</p>
            {resultado.pendencias && resultado.pendencias.length > 0 ? (
              <ul>
                {resultado.pendencias.map((p) => (
                  <li key={`${p.imagemId}-${p.onde === 'logo' ? 'logo' : p.onde.banner}`}>
                    {textoPendencia(p)}
                  </li>
                ))}
              </ul>
            ) : null}
          </Aviso>
        ) : null}
        {resultado?.tipo === 'sucesso' ? <Aviso tipo="sucesso">{resultado.mensagem}</Aviso> : null}
      </div>

      <div className="aparencia-abas linha" role="group" aria-label="Mostrar">
        <Botao
          variante={aba === 'editar' ? 'primario' : 'secundario'}
          aria-pressed={aba === 'editar'}
          onClick={() => setAba('editar')}
        >
          Editar
        </Botao>
        <Botao
          variante={aba === 'previa' ? 'primario' : 'secundario'}
          aria-pressed={aba === 'previa'}
          onClick={() => setAba('previa')}
        >
          Ver prévia
        </Botao>
      </div>

      <div className="aparencia">
        <form
          noValidate
          className="aparencia-formulario"
          data-oculto-celular={aba !== 'editar' || undefined}
          onSubmit={(evento) => void salvar(evento)}
        >
          <fieldset disabled={!podeEditar} className="aparencia-campos">
            <legend className="so-leitor">Tema da loja</legend>
            <SecaoCores formulario={formulario} />
            <SecaoEstilo formulario={formulario} />
          </fieldset>
          <SecaoImagens
            api={api}
            imagens={imagens}
            valores={valores}
            rascunho={dados.rascunho}
            publicado={dados.publicado}
            podeEditar={podeEditar}
            recarregar={recarregarImagens}
            aoUsarLogo={(id) => formulario.setValue('logoImagemId', id, { shouldDirty: true })}
            aoAdicionarBanner={(id) =>
              banners.append({
                imagemId: id,
                titulo: null,
                subtitulo: null,
                textoAlternativo: null,
                link: null,
              })
            }
          />
          <fieldset disabled={!podeEditar} className="aparencia-campos">
            <legend className="so-leitor">Banners</legend>
            <SecaoBanners
              api={api}
              formulario={formulario}
              banners={banners}
              imagens={mapaImagens}
              categorias={categorias}
            />
          </fieldset>
          <SecaoHistorico
            api={api}
            chave={`${dados.versao}-${releituraHistorico}`}
            podeEditar={podeEditar}
            versaoVista={typeof modoPrevia === 'object' ? modoPrevia.versao.versao : null}
            restaurando={restaurando}
            ocupado={ocupado !== null}
            aoVer={verVersao}
            aoRestaurar={(versao) => void restaurar(versao)}
          />
          {podeEditar ? (
            <BarraSalvar situacao={situacao}>
              <Botao type="submit" ocupado={ocupado === 'salvar'} disabled={!alterado || !!ocupado}>
                Salvar rascunho
              </Botao>
              <Botao
                variante="primario"
                ocupado={ocupado === 'publicar'}
                disabled={(!precisaSalvar && !dados.alteracoesPendentes) || !!ocupado}
                onClick={() => void publicar()}
              >
                Publicar
              </Botao>
            </BarraSalvar>
          ) : (
            <p className="dica">{situacao}</p>
          )}
        </form>
        <div
          className="aparencia-previa-coluna"
          data-oculto-celular={aba !== 'previa' || undefined}
        >
          <PreviaTema
            modo={modoPrevia}
            aoMudarModo={mudarModoPrevia}
            emEdicao={valores}
            publicado={dados.publicado}
            imagens={mapaImagens}
            nomeLoja={loja.nome}
          />
        </div>
      </div>
    </div>
  );
}
