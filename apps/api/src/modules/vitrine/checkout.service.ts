import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type {
  CheckoutConflito,
  CheckoutEntrada,
  CotacaoFreteResposta,
  PagamentoVitrineResposta,
  PedidoResposta,
  SimulacaoPagamentoConflito,
} from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import {
  adaptadoresFalsosPermitidos,
  CONFIGURACAO,
  type Configuracao,
  simulacaoPagamentoLiberada,
} from '../../config/configuracao.js';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { resumoDoErro } from '../../infra/erros/filtro-excecoes.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import {
  type CotacaoFrete,
  CotacaoFreteService,
  FreteIndisponivelError,
} from '../frete/cotacao-frete.service.js';
import { ProvedorPagamentoFalso } from '../pagamentos/provedor-pagamento-falso.js';
import { ResolvedorProvedorPagamento } from '../pagamentos/resolvedor-provedor-pagamento.js';
import { PedidosService, SemSaldoError } from '../pedidos/pedidos.service.js';
import {
  VERIFICADOR_HUMANO,
  type VerificadorHumano,
} from '../verificacao-humana/verificador-humano.js';
import { CarrinhoService, type ItemCheckout, type LinhaCarrinho } from './carrinho.service.js';
import { criarResumosCheckout } from './checkout-resumos.js';
import { ipDesconhecido, redeDoIp } from './rede-ip.js';

/** Tetos na janela dos limites (15 min). */
const MAX_POR_IP = 10;
const MAX_POR_CARRINHO = 10;
/** Todo envio do carrinho, repetições incluídas. */
const MAX_ENVIOS_POR_CARRINHO = 100;
const MAX_POR_CPF = 5;
const MAX_COTACOES_POR_IP = 60;
/** Simulações de pagamento (botão de teste) por IP e por carrinho. */
const MAX_SIMULACOES = 10;
/** Trava por carrinho: some sozinha se o processo cair. Quem espera tenta por cerca de 5 s. */
const VALIDADE_TRAVA_MS = 30_000;
const ESPERA_TRAVA_MS = 100;
const MAX_ESPERAS_TRAVA = 50;
const TENTATIVAS_LIMPEZA = 2;
const SCRIPT_SOLTAR =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

export interface ResultadoCheckout {
  pedido: PedidoResposta;
  /** Resposta repetida pela mesma chave de idempotência (200 em vez de 201). */
  repetido: boolean;
}

const MENSAGENS: Record<CheckoutConflito['motivo'], string> = {
  sem_saldo: 'Parte dos itens não está mais disponível.',
  total_alterado: 'O valor do pedido mudou. Confira antes de finalizar.',
  carrinho_vazio: 'O carrinho está vazio.',
  em_andamento: 'Este pedido ainda está sendo processado. Aguarde um instante.',
  ja_finalizado: 'Este carrinho já virou um pedido que aguarda pagamento.',
  metodo_indisponivel: 'Esta loja não aceita esta forma de pagamento no momento.',
  pagamento_indisponivel: 'Esta loja não está recebendo pagamentos no momento.',
  frete_indisponivel: 'Esta loja não está fazendo entregas no momento.',
  frete_alterado: 'As opções de entrega mudaram. Escolha a entrega de novo.',
  sem_entrega: 'Não entregamos neste CEP.',
};

const conflito = (dados: CheckoutConflito) =>
  new ConflictException({ statusCode: 409, message: MENSAGENS[dados.motivo], ...dados });

/** Checkout rápido, sem conta (etapa 4b, fatia 3a; decisão 0006). */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);
  private readonly resumos: ReturnType<typeof criarResumosCheckout>;
  private readonly simulacaoLiberada: boolean;

  constructor(
    @Inject(CONFIGURACAO) config: Configuracao,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(VERIFICADOR_HUMANO) private readonly verificador: VerificadorHumano,
    private readonly provedores: ResolvedorProvedorPagamento,
    private readonly fretes: CotacaoFreteService,
    private readonly falso: ProvedorPagamentoFalso,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly limites: LimitesService,
    private readonly carrinho: CarrinhoService,
    private readonly pedidos: PedidosService,
  ) {
    if (!config.CHAVE_HMAC) throw new Error('CHAVE_HMAC não configurada.');
    this.resumos = criarResumosCheckout(Buffer.from(config.CHAVE_HMAC, 'base64'));
    // A simulação é do pagamento falso: só onde ele vale.
    this.simulacaoLiberada =
      simulacaoPagamentoLiberada(config) && adaptadoresFalsosPermitidos(config);
    if (this.simulacaoLiberada && config.NODE_ENV === 'production') {
      this.logger.warn(
        'simulação de pagamento liberada em produção (PERMITIR_SIMULAR_PAGAMENTO=sim): nunca com lojas reais',
      );
    }
  }

  /**
   * Formas de pagamento que a loja aceita agora, para o checkout montar as opções (etapa 5,
   * fatia 4b), e o desafio anti-robô (fatia 7). Lista vazia sem integração ativa. Não decifra
   * credencial nem chama o provedor.
   */
  async pagamento(): Promise<PagamentoVitrineResposta> {
    const metodos = await this.provedores.metodosAtivos(this.contexto.tenantIdObrigatorio());
    return { metodos: metodos ?? [], verificacao: this.verificador.desafio };
  }

  async cotarFrete(token: string | null, cep: string): Promise<CotacaoFreteResposta> {
    const valido = this.exigirToken(token);
    await this.limitarPorIp('vitrine-frete', MAX_COTACOES_POR_IP);
    await this.tetos().porValor('vitrine-frete-carrinho', valido, MAX_COTACOES_POR_IP);
    const linhas = await this.carrinho.linhas(valido);
    if (linhas.length === 0) throw conflito({ motivo: 'carrinho_vazio' });
    const { opcoes } = await this.cotar(cep, linhas);
    return {
      opcoes: opcoes.map(({ id, nome, transportadora, prazoDias, valorCentavos }) => ({
        id,
        nome,
        transportadora,
        prazoDias,
        valorCentavos,
      })),
    };
  }

  /**
   * Cria o pedido a partir do carrinho. A mesma chave com o mesmo conteúdo devolve o mesmo pedido,
   * mesmo que o carrinho já tenha sido apagado; com outro conteúdo, 422.
   */
  async finalizar(
    token: string | null,
    chaveIdempotencia: string,
    entrada: CheckoutEntrada,
  ): Promise<ResultadoCheckout> {
    const valido = this.exigirToken(token);
    const tetos = this.tetos();
    await this.limitarPorIp('vitrine-checkout', MAX_POR_IP);
    const carrinhoResumo = this.resumos.carrinho(valido);
    // O token anti-robô muda a cada tentativa: fora do resumo, a repetição com a mesma chave
    // devolve o mesmo pedido em vez de 422.
    const { verificacaoHumana, ...conteudo } = entrada;
    const hashCorpo = this.resumos.corpo(conteudo, carrinhoResumo);
    const repetir = () => this.repetido(chaveIdempotencia, hashCorpo);
    // Reenviar um pedido já criado (rede caiu) não gasta o teto do carrinho nem o do CPF; só um
    // teto alto, que vale também sem o IP do cliente.
    await tetos.porValor('vitrine-checkout-envio', valido, MAX_ENVIOS_POR_CARRINHO);
    const anterior = await repetir();
    if (anterior) return anterior;
    // Sem integração de pagamento ativa não há como cobrar: recusa antes de gastar os tetos e da
    // trava (decisão 0008). A forma escolhida precisa estar entre as que a integração ativa aceita
    // (etapa 5, fatia 4a). A repetição de um pedido já criado passou acima.
    const metodos = await this.provedores.metodosAtivos(this.contexto.tenantIdObrigatorio());
    if (!metodos) throw conflito({ motivo: 'pagamento_indisponivel' });
    if (!metodos.includes(entrada.metodoPagamento)) {
      throw conflito({ motivo: 'metodo_indisponivel' });
    }
    if (!(await this.fretes.temFreteAtivo())) throw conflito({ motivo: 'frete_indisponivel' });
    await tetos.porValor('vitrine-checkout-carrinho', valido, MAX_POR_CARRINHO);
    // O teto do CPF só conta pedidos criados: tentativas com o CPF de outra pessoa não a
    // bloqueiam.
    const acaoCpf = 'vitrine-checkout-cpf';
    await tetos.conferirValor(acaoCpf, entrada.cliente.cpf, MAX_POR_CPF);
    // Depois dos tetos (não gasta chamada ao provedor com quem já passou do limite) e antes da
    // trava. A repetição de um pedido criado não chega aqui: o token vale uma vez só.
    const humano = await this.verificador.verificar(verificacaoHumana ?? null);
    if (!humano) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Não foi possível confirmar a verificação. Tente de novo.',
        motivo: 'verificacao_humana',
      });
    }

    // Uma finalização por carrinho de cada vez: duas chaves em paralelo não viram dois pedidos.
    const trava = chaveRedisDaLoja(
      this.contexto.tenantIdObrigatorio(),
      'checkout-trava',
      carrinhoResumo,
    );
    const dono = randomUUID();
    for (let espera = 0; ; espera++) {
      if ((await this.redis.set(trava, dono, 'PX', VALIDADE_TRAVA_MS, 'NX')) === 'OK') break;
      await esperar(ESPERA_TRAVA_MS);
      const vencedor = await repetir();
      if (vencedor) return vencedor;
      if (espera >= MAX_ESPERAS_TRAVA) throw conflito({ motivo: 'em_andamento' });
    }

    try {
      let criado: Awaited<ReturnType<CheckoutService['criar']>>;
      try {
        criado = await this.criar(valido, {
          chaveIdempotencia,
          hashCorpo,
          carrinhoResumo,
          entrada,
        });
      } catch (erro) {
        // Outra requisição com a mesma chave pode ter criado o pedido (trava vencida, chave única
        // no banco): a resposta é o pedido dela.
        const vencedor = await repetir();
        if (vencedor) return vencedor;
        if (erro instanceof SemSaldoError) {
          throw conflito({ motivo: 'sem_saldo', variacaoIds: erro.variacaoIds });
        }
        throw erro;
      }

      // O pedido já existe: uma falha daqui em diante faria o comprador achar que não comprou.
      try {
        await tetos.registrarValor(acaoCpf, entrada.cliente.cpf);
      } catch (erro) {
        this.logger.warn(resumoDoErro(erro), 'registro do teto por CPF falhou');
      }
      await this.limparCarrinho(valido, criado.linhas);
      return { pedido: criado.pedido, repetido: false };
    } finally {
      await this.redis
        .eval(SCRIPT_SOLTAR, 1, trava, dono)
        .catch((erro: unknown) => this.logger.warn(resumoDoErro(erro), 'trava não solta'));
    }
  }

  async pedido(token: string | null, pedidoId: string): Promise<PedidoResposta> {
    const pedido = token
      ? await this.banco.transacao((tx) =>
          this.pedidos.buscarDoCarrinho(
            tx,
            this.contexto.tenantIdObrigatorio(),
            pedidoId,
            this.resumos.carrinho(token),
          ),
        )
      : null;
    if (!pedido) throw new NotFoundException('Pedido não encontrado.');
    // Sem a liberação da simulação (produção), a página nunca mostra o botão.
    if (!this.simulacaoLiberada && pedido.pagamento?.simulavel) {
      return { ...pedido, pagamento: { ...pedido.pagamento, simulavel: false } };
    }
    return pedido;
  }

  /**
   * Botão de teste da loja (fatia 4b): "paga" a cobrança no provedor falso, que depois envia o
   * webhook pelo worker. Não espera a confirmação. 404 com outro provedor ou pedido de outro
   * carrinho; 409 nao_simulavel fora das condições (as mesmas de `simulavel` na resposta).
   */
  async simularPagamento(token: string | null, pedidoId: string): Promise<PedidoResposta> {
    // Só existe onde o falso vale e, em produção, só com PERMITIR_SIMULAR_PAGAMENTO=sim. A cobrança
    // precisa ser do falso (cobrancaSimulavel).
    if (!this.simulacaoLiberada) {
      throw new NotFoundException('Pedido não encontrado.');
    }
    const valido = this.exigirToken(token);
    await this.limitarPorIp('vitrine-simular-pagamento', MAX_SIMULACOES);
    await this.tetos().porValor('vitrine-simular-pagamento-carrinho', valido, MAX_SIMULACOES);

    const tenantId = this.contexto.tenantIdObrigatorio();
    const cobranca = await this.banco.transacao((tx) =>
      this.pedidos.cobrancaSimulavel(tx, tenantId, pedidoId, this.resumos.carrinho(valido)),
    );
    if (!cobranca) throw new NotFoundException('Pedido não encontrado.');
    const naoSimulavel = () =>
      new ConflictException({
        statusCode: 409,
        message: 'Este pagamento não pode ser simulado.',
        motivo: 'nao_simulavel',
      } satisfies SimulacaoPagamentoConflito & Record<string, unknown>);
    if (!cobranca.idExterno) throw naoSimulavel();
    // Chamada ao "provedor", fora de transação (como uma chamada externa).
    if (!(await this.falso.simularPagamento(cobranca.idExterno))) throw naoSimulavel();
    return this.pedido(valido, pedidoId);
  }

  private async criar(
    token: string,
    dados: {
      chaveIdempotencia: string;
      hashCorpo: string;
      carrinhoResumo: string;
      entrada: CheckoutEntrada;
    },
  ): Promise<{ pedido: PedidoResposta; linhas: LinhaCarrinho[] }> {
    const { entrada, ...marcas } = dados;
    const linhas: LinhaCarrinho[] = await this.carrinho.linhas(token);
    if (linhas.length === 0) throw conflito({ motivo: 'carrinho_vazio' });

    // O carrinho ainda tem exatamente as linhas de um pedido dele, todas anteriores ao pedido (a
    // limpeza falhou): outra chave (página recarregada) não vira um segundo pedido. Comprar de novo
    // o mesmo item depois de uma limpeza bem-sucedida cria linha nova e segue normalmente.
    const ultimo = await this.banco.transacao((tx) =>
      this.pedidos.itensDoUltimoAguardando(
        tx,
        this.contexto.tenantIdObrigatorio(),
        dados.carrinhoResumo,
      ),
    );
    if (ultimo && naoLimpo(linhas, ultimo)) {
      await this.limparCarrinho(token, linhas);
      throw conflito({ motivo: 'ja_finalizado', pedidoId: ultimo.pedidoId });
    }

    // Fora da transação (chamada a terceiro); normalmente sai do cache da cotação da página. O
    // valor é sempre o da cotação, nunca o do cliente.
    const cotacao = await this.cotar(entrada.endereco.cep, linhas);

    const pedido = await this.banco.transacao(async (tx) => {
      const itens = await this.carrinho.itensParaCheckout(tx, linhas);
      const emFalta = itens.filter((i) => !i.disponivel).map((i) => i.variacaoId);
      // Nunca cria um pedido sem parte dos itens.
      if (emFalta.length > 0) throw conflito({ motivo: 'sem_saldo', variacaoIds: emFalta });
      // Depois do saldo: carrinho todo indisponível é sem_saldo, não sem_entrega.
      if (cotacao.opcoes.length === 0) throw conflito({ motivo: 'sem_entrega' });
      const opcao = entrada.opcaoFreteId
        ? cotacao.opcoes.find((o) => o.id === entrada.opcaoFreteId)
        : cotacao.opcoes[0];
      if (!opcao) throw conflito({ motivo: 'frete_alterado' });
      const disponiveis = itens.filter(
        (i): i is Extract<ItemCheckout, { disponivel: true }> => i.disponivel,
      );
      const total =
        opcao.valorCentavos +
        disponiveis.reduce((s, i) => s + i.precoUnitarioCentavos * i.quantidade, 0);
      if (total !== entrada.totalEsperadoCentavos) {
        throw conflito({ motivo: 'total_alterado', totalCentavos: total });
      }
      return this.pedidos.criar(tx, {
        ...marcas,
        tenantId: this.contexto.tenantIdObrigatorio(),
        metodoPagamento: entrada.metodoPagamento,
        cliente: entrada.cliente,
        endereco: entrada.endereco,
        freteCentavos: opcao.valorCentavos,
        frete: {
          provedor: cotacao.provedor,
          servicoId: opcao.id,
          nome: opcao.nome,
          transportadora: opcao.transportadora,
          prazoDias: opcao.prazoDias,
          contingencia: opcao.contingencia,
          volumes: opcao.volumes,
        },
        itens: disponiveis.map(({ disponivel: _, ...item }) => item),
      });
    });
    return { pedido, linhas };
  }

  private async repetido(chave: string, hashCorpo: string): Promise<ResultadoCheckout | null> {
    const existente = await this.banco.transacao((tx) =>
      this.pedidos.buscarPorChave(tx, this.contexto.tenantIdObrigatorio(), chave),
    );
    if (!existente) return null;
    if (existente.hashCorpo !== hashCorpo) {
      throw new UnprocessableEntityException('Chave de idempotência já usada com outros dados.');
    }
    return { pedido: existente.pedido, repetido: true };
  }

  /**
   * Cotação do frete do carrinho (fatia 8c): 409 frete_indisponivel sem frete ativo (decisão 0009);
   * 503 frete_indisponivel com o provedor fora do ar e sem contingência.
   */
  private async cotar(cep: string, linhas: LinhaCarrinho[]): Promise<CotacaoFrete> {
    let cotacao: CotacaoFrete | null;
    try {
      cotacao = await this.fretes.cotar(cep, (tx) => this.carrinho.itensParaFrete(tx, linhas));
    } catch (erro) {
      if (!(erro instanceof FreteIndisponivelError)) throw erro;
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: 'Não foi possível calcular o frete agora. Tente de novo em instantes.',
        motivo: 'frete_indisponivel',
      } satisfies CheckoutConflito & Record<string, unknown>);
    }
    if (!cotacao) throw conflito({ motivo: 'frete_indisponivel' });
    return cotacao;
  }

  private exigirToken(token: string | null): string {
    if (!token) throw new BadRequestException('Carrinho não informado.');
    return token;
  }

  /** Tetos com as chaves da loja do contexto (`tenant:{id}:limite:...`). */
  private tetos() {
    return this.limites.daLoja(this.contexto.tenantIdObrigatorio());
  }

  /** Tira do carrinho o que virou pedido, com uma nova tentativa; falha só vai para o log. */
  private async limparCarrinho(token: string, linhas: LinhaCarrinho[]): Promise<void> {
    for (let tentativa = 1; ; tentativa++) {
      try {
        await this.carrinho.removerCompradas(token, linhas);
        return;
      } catch (erro) {
        if (tentativa >= TENTATIVAS_LIMPEZA) {
          this.logger.warn(resumoDoErro(erro), 'limpeza do carrinho depois do pedido falhou');
          return;
        }
      }
    }
  }

  /**
   * IP junto com a loja (IPv6 pela rede /64). Sem o IP do cliente, valem só os tetos por carrinho
   * e CPF, e o aviso vai para o log uma vez por janela.
   */
  private async limitarPorIp(acao: string, maximo: number): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const tetos = this.limites.daLoja(tenantId);
    const ip = this.contexto.atual()?.ip ?? null;
    if (ipDesconhecido(ip)) {
      if ((await tetos.contarPorIp('vitrine-checkout-sem-ip', null)) <= 1) {
        // A loja vai no log pelo contexto (tenant_id).
        this.logger.warn('checkout sem o IP do cliente (confira SALTOS_PROXY na loja)');
      }
      return;
    }
    await tetos.porIp(acao, redeDoIp(ip), maximo);
  }
}

/**
 * As linhas são as do pedido (mesmas variações e quantidades; uma linha por variação) e todas já
 * estavam no carrinho quando ele foi criado.
 */
function naoLimpo(
  linhas: LinhaCarrinho[],
  pedido: { criadoEm: Date; itens: { variacaoId: string; quantidade: number }[] },
): boolean {
  if (linhas.length !== pedido.itens.length) return false;
  const quantidades = new Map(pedido.itens.map((i) => [i.variacaoId, i.quantidade]));
  return linhas.every(
    (l) =>
      quantidades.get(l.variacaoId) === l.quantidade && l.adicionadoEm < pedido.criadoEm.getTime(),
  );
}
