import { z } from 'zod';
import { validarBrCode } from '../br-code.js';
import {
  type CobrancaConsultada,
  type CobrancaCriada,
  ErroProvedorPagamento,
  type EventoWebhookPagamento,
  type NovaCobranca,
  type ProvedorPagamento,
} from '../provedor-pagamento.js';
import type { ClienteAsaas } from './cliente-asaas.js';
import { statusDoAsaas } from './status-asaas.js';
import { centavosParaReais, dataVencimento, reaisParaCentavos } from './valores.js';

/** Ids do Asaas (`pay_…`, `cus_…`): só o que pode entrar num caminho sem escapar. */
const idAsaas = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cobrancaSchema = z.object({
  id: idAsaas,
  status: z.string().max(64),
  value: z.number().nonnegative(),
  externalReference: z.string().max(200).nullish(),
  deleted: z.boolean().optional().default(false),
});
type CobrancaAsaas = z.infer<typeof cobrancaSchema>;

const clienteSchema = z.object({
  id: idAsaas,
  deleted: z.boolean().optional().default(false),
  notificationDisabled: z.boolean().optional().default(false),
});
const lista = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const qrPixSchema = z.object({ payload: z.string().min(1).max(512) });

/** Descrição da cobrança no Asaas: nada de dado pessoal (o extrato do lojista e do comprador a mostra). */
const DESCRICAO = 'Pedido da loja virtual (Pix)';

/**
 * Adaptador do Asaas (etapa 5, fatia 3b; docs/integracoes/asaas.md). Uma instância por integração:
 * a conta é do lojista, e a chave de API (no ClienteAsaas) é a dele. Chama a API fora de transação,
 * numa fila (timeout no cliente, repetição com a fila). Sem webhook até a 3c: a confirmação vem da
 * consulta que a expiração faz antes de expirar.
 */
export class ProvedorPagamentoAsaas implements ProvedorPagamento {
  readonly nome = 'asaas';

  constructor(
    /** Loja da integração: a dona da conta no Asaas. */
    private readonly tenantId: string,
    private readonly cliente: ClienteAsaas,
  ) {}

  /** Chamada leve e autenticada. Na 3c, esta etapa também cria ou atualiza o webhook. */
  async testarConexao(): Promise<void> {
    await this.cliente.get('/webhooks', lista(z.unknown()), { consulta: { limit: '1' } });
  }

  /**
   * Idempotente pela chave (`externalReference`): o Asaas não tem cabeçalho de idempotência, então
   * antes de criar procura a cobrança da mesma chave. Cliente reaproveitado pelo CPF.
   */
  async criarCobranca(dados: NovaCobranca): Promise<CobrancaCriada> {
    if (!Number.isSafeInteger(dados.valorCentavos) || dados.valorCentavos <= 0) {
      throw new ErroProvedorPagamento('valor_invalido', 'Valor da cobrança inválido.', false);
    }
    if (!UUID.test(dados.chaveIdempotencia)) {
      throw new ErroProvedorPagamento('chave_invalida', 'Chave de idempotência inválida.', false);
    }
    const cobranca =
      (await this.cobrancaDaChave(dados.chaveIdempotencia)) ?? (await this.novaCobranca(dados));
    // Como o falso: a mesma chave com outro valor é recusada, nunca reaproveitada.
    if (reaisParaCentavos(cobranca.value) !== dados.valorCentavos) {
      throw new ErroProvedorPagamento(
        'chave_reutilizada',
        'Chave de idempotência já usada com outro valor.',
        false,
      );
    }
    const qr = await this.cliente.get(`/payments/${cobranca.id}/pixQrCode`, qrPixSchema);
    if (!validarBrCode(qr.payload)) {
      throw new ErroProvedorPagamento('resposta_invalida', 'Código Pix inválido do Asaas.', true);
    }
    return {
      idExterno: cobranca.id,
      status: statusDoAsaas(cobranca.status, cobranca.deleted),
      pixCopiaCola: qr.payload,
    };
  }

  /**
   * null se o Asaas não conhece a cobrança nesta conta. A loja é a da integração, e só se a
   * referência for uma chave de cobrança nossa (UUID): cobrança criada à mão no Asaas não conta.
   */
  async consultarCobranca(idExterno: string): Promise<CobrancaConsultada | null> {
    if (!idAsaas.safeParse(idExterno).success) return null;
    const cobranca = await this.cliente.get(`/payments/${idExterno}`, cobrancaSchema, {
      aceita404: true,
    });
    if (!cobranca || !cobranca.externalReference || !UUID.test(cobranca.externalReference)) {
      return null;
    }
    return {
      idExterno: cobranca.id,
      status: statusDoAsaas(cobranca.status, cobranca.deleted),
      valorCentavos: reaisParaCentavos(cobranca.value),
      tenantId: this.tenantId,
      chaveIdempotencia: cobranca.externalReference,
    };
  }

  /** Fatia 3c: token `asaas-access-token` em tempo constante. Até lá, todo webhook é recusado (401). */
  validarWebhook(): EventoWebhookPagamento | null {
    return null;
  }

  estornar(): Promise<void> {
    return Promise.reject(
      new ErroProvedorPagamento('nao_suportado', 'Estorno ainda não suportado.', false),
    );
  }

  /** A cobrança viva com a chave, se uma tentativa anterior já a criou. */
  private async cobrancaDaChave(chave: string): Promise<CobrancaAsaas | null> {
    const { data } = await this.cliente.get('/payments', lista(cobrancaSchema), {
      consulta: { externalReference: chave },
    });
    return data.find((c) => !c.deleted && c.externalReference === chave) ?? null;
  }

  private async novaCobranca(dados: NovaCobranca): Promise<CobrancaAsaas> {
    const cliente = await this.clienteDoComprador(dados);
    return this.cliente.post(
      '/payments',
      {
        customer: cliente,
        billingType: 'PIX',
        value: centavosParaReais(dados.valorCentavos),
        dueDate: dataVencimento(dados.expiraEm),
        externalReference: dados.chaveIdempotencia,
        description: DESCRICAO,
      },
      cobrancaSchema,
    );
  }

  /**
   * Id do cliente no Asaas: o primeiro com o CPF, não apagado e sem notificações, ou um novo.
   * Cliente com notificações ligadas (criado à mão pelo lojista) não é reaproveitado: o Asaas
   * mandaria e-mail ou SMS ao comprador, até de cobrança vencida de pedido expirado. Só nome e CPF
   * (o mínimo que o Asaas exige; sem notificações, o e-mail não serve para nada lá).
   */
  private async clienteDoComprador({ cliente }: NovaCobranca): Promise<string> {
    const { data } = await this.cliente.get('/customers', lista(clienteSchema), {
      consulta: { cpfCnpj: cliente.cpf },
    });
    const existente = data.find((c) => !c.deleted && c.notificationDisabled);
    if (existente) return existente.id;
    const novo = await this.cliente.post(
      '/customers',
      { name: cliente.nome, cpfCnpj: cliente.cpf, notificationDisabled: true },
      clienteSchema,
    );
    return novo.id;
  }
}
