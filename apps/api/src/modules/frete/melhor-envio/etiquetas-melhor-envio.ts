import { z } from 'zod';
import {
  type DadosEtiqueta,
  ErroProvedorFrete,
  type OperacoesEtiqueta,
  type PessoaEtiqueta,
  type SituacaoEtiqueta,
} from '../provedor-frete.js';
import {
  AGENTE,
  type ClienteMelhorEnvio,
  type CredenciaisMelhorEnvio,
  type LogMelhorEnvio,
} from './cliente-melhor-envio.js';

/** Id de etiqueta do Melhor Envio (uuid na prática; número no exemplo da documentação). */
export const ID_ETIQUETA = /^[A-Za-z0-9-]{1,64}$/;
/** Rastreio e protocolo: só o que cabe num identificador (ex.: ME220021P96BR, ORD-20220395517). */
const CODIGO_ENVIO = /^[A-Za-z0-9-]{1,64}$/;
const SERVICO = /^\d{1,9}$/;

const idSchema = z
  .union([z.string(), z.int().min(0)])
  .transform(String)
  .pipe(z.string().regex(ID_ETIQUETA));

const dataSchema = z.string().nullish();
const codigoSchema = z
  .string()
  .nullish()
  .transform((valor) => (valor && CODIGO_ENVIO.test(valor) ? valor : null));

/** Só o que decide o estado: a resposta traz remetente e destinatário, que não saem daqui. */
const pedidoSchema = z.object({
  status: z.string().max(64).nullish(),
  paid_at: dataSchema,
  generated_at: dataSchema,
  posted_at: dataSchema,
  delivered_at: dataSchema,
  canceled_at: dataSchema,
  tracking: codigoSchema,
  self_tracking: codigoSchema,
  protocol: codigoSchema,
});

const POSTADO = new Set(['posted', 'delivered', 'undelivered']);

const erro = {
  saldo: () =>
    new ErroProvedorFrete(
      'saldo_insuficiente',
      'Saldo insuficiente na carteira do Melhor Envio.',
      false,
    ),
  cancelamento: () =>
    new ErroProvedorFrete('cancelamento_recusado', 'O Melhor Envio recusou o cancelamento.', false),
  servico: () => new ErroProvedorFrete('servico_invalido', 'Serviço de frete inválido.', false),
  id: () => new ErroProvedorFrete('resposta_invalida', 'Etiqueta inválida.', false),
  impressao: () =>
    new ErroProvedorFrete('resposta_invalida', 'Endereço de impressão inesperado.', true),
};

/** Reais com 2 casas, a partir de centavos. */
const reais = (centavos: number) => Math.round(centavos) / 100;

function pessoa(dados: PessoaEtiqueta, inscricaoEstadual?: string) {
  const { endereco } = dados;
  return {
    name: dados.nome,
    phone: dados.telefone,
    email: dados.email,
    ...(dados.documento.length === 14
      ? { company_document: dados.documento }
      : { document: dados.documento }),
    ...(inscricaoEstadual ? { state_register: inscricaoEstadual } : {}),
    address: endereco.logradouro,
    complement: endereco.complemento ?? '',
    number: endereco.numero,
    district: endereco.bairro,
    city: endereco.cidade,
    state_abbr: endereco.uf,
    country_id: 'BR',
    postal_code: endereco.cep,
  };
}

/**
 * Etiquetas do Melhor Envio (etapa 5, fatia 8d; docs/integracoes/melhor-envio.md): carrinho, compra
 * com o saldo da carteira, geração, impressão e cancelamento, um volume por etiqueta. A consulta
 * (`GET /orders/{id}`) é o estado real: quem usa consulta antes de repetir qualquer passo.
 */
export class EtiquetasMelhorEnvio implements OperacoesEtiqueta {
  constructor(
    private readonly cliente: ClienteMelhorEnvio,
    private readonly credenciais: CredenciaisMelhorEnvio,
    private readonly log: LogMelhorEnvio,
  ) {}

  async colocarNoCarrinho(dados: DadosEtiqueta): Promise<string> {
    if (!SERVICO.test(dados.servicoId)) throw erro.servico();
    const { volume, documento, remetente } = dados;
    const nfe = documento.tipo === 'nfe';
    const corpo = {
      service: Number(dados.servicoId),
      // Inscrição estadual só com NF-e e CNPJ; na declaração, nenhuma (documentação do carrinho).
      from: pessoa(
        remetente,
        nfe && remetente.documento.length === 14 ? (remetente.inscricaoEstadual ?? '') : undefined,
      ),
      to: pessoa(dados.destinatario),
      products: dados.produtos.map((p) => ({
        name: p.nome.slice(0, 255),
        quantity: p.quantidade,
        unitary_value: reais(p.precoUnitarioCentavos),
      })),
      volumes: [
        {
          height: volume.alturaCm,
          width: volume.larguraCm,
          length: volume.comprimentoCm,
          weight: volume.pesoKg,
        },
      ],
      options: {
        insurance_value: reais(volume.valorDeclaradoCentavos),
        receipt: false,
        own_hand: false,
        reverse: false,
        non_commercial: !nfe,
        ...(nfe ? { invoice: { key: documento.chave } } : {}),
        platform: AGENTE,
        tags: [{ tag: dados.marcador, url: null }],
      },
    };
    const { id } = await this.cliente.post(
      this.credenciais.accessToken,
      '/api/v2/me/cart',
      corpo,
      z.object({ id: idSchema }),
    );
    return id;
  }

  async consultar(idExterno: string): Promise<SituacaoEtiqueta> {
    const p = await this.cliente.get(
      this.credenciais.accessToken,
      `/api/v2/me/orders/${this.id(idExterno)}`,
      pedidoSchema,
    );
    const status = p.status ?? '';
    const cancelado = Boolean(p.canceled_at) || status === 'canceled';
    const entregue = Boolean(p.delivered_at) || status === 'delivered';
    const naoEntregue = !entregue && status === 'undelivered';
    const postado = Boolean(p.posted_at) || entregue || POSTADO.has(status);
    const gerado = Boolean(p.generated_at) || postado || status === 'generated';
    const pago = Boolean(p.paid_at) || gerado || status === 'paid' || status === 'released';
    return {
      pago,
      gerado,
      cancelado,
      postado,
      entregue,
      naoEntregue,
      // O da transportadora pode chegar depois da postagem; até lá, o do próprio Melhor Envio.
      rastreio: p.tracking ?? p.self_tracking,
      protocolo: p.protocol,
    };
  }

  async comprar(idExterno: string): Promise<void> {
    await this.cliente.post(
      this.credenciais.accessToken,
      '/api/v2/me/shipment/checkout',
      { orders: [this.id(idExterno)] },
      z.unknown(),
      // O código exato do saldo insuficiente fica a conferir no sandbox: o texto decide, sem sair.
      (_status, texto) =>
        /saldo|balance|insufficient|insuficiente/i.test(texto) ? erro.saldo() : null,
    );
  }

  async gerar(idExterno: string): Promise<void> {
    await this.cliente.post(
      this.credenciais.accessToken,
      '/api/v2/me/shipment/generate',
      { orders: [this.id(idExterno)] },
      z.unknown(),
    );
  }

  async urlImpressao(idsExternos: readonly string[]): Promise<string> {
    const { url } = await this.cliente.post(
      this.credenciais.accessToken,
      '/api/v2/me/shipment/print',
      { mode: 'private', orders: idsExternos.map((id) => this.id(id)) },
      z.object({ url: z.url().max(2048) }),
    );
    // Só o host do ambiente da integração: o painel abre esta URL para o lojista.
    if (new URL(url).origin !== this.cliente.origem) {
      this.log.warn({ caminho: '/api/v2/me/shipment/print' }, 'impressão fora do host esperado');
      throw erro.impressao();
    }
    return url;
  }

  async cancelar(idExterno: string): Promise<boolean> {
    const id = this.id(idExterno);
    const resposta = await this.cliente.post(
      this.credenciais.accessToken,
      '/api/v2/me/shipment/cancel',
      { order: { id, reason_id: '2', description: 'Cancelada pelo lojista.' } },
      z.record(z.string(), z.object({ canceled: z.boolean() }).loose()),
      (status) => (status === 422 ? erro.cancelamento() : null),
    );
    return resposta[id]?.canceled === true;
  }

  /** O id vai na URL e no corpo: só o formato esperado. */
  private id(idExterno: string): string {
    if (!ID_ETIQUETA.test(idExterno)) throw erro.id();
    return idExterno;
  }
}
