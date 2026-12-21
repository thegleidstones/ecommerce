import { MAX_VALOR_FRETE_CENTAVOS } from '@ecommerce/contratos';
import { z } from 'zod';
import type { VolumeFrete } from '../frete-do-pedido.js';
import {
  ErroProvedorFrete,
  type OperacoesEtiqueta,
  type OpcaoCotada,
  type PedidoCotacao,
  type ProvedorFrete,
} from '../provedor-frete.js';
import type {
  ClienteMelhorEnvio,
  CredenciaisMelhorEnvio,
  LogMelhorEnvio,
} from './cliente-melhor-envio.js';
import { EtiquetasMelhorEnvio } from './etiquetas-melhor-envio.js';

const CAMINHO_COTACAO = '/api/v2/me/shipment/calculate';

/** Cotação de conferência: os CEPs e o pacote do exemplo da documentação, sem dado de ninguém. */
const COTACAO_DE_TESTE = {
  from: { postal_code: '96020360' },
  to: { postal_code: '01018020' },
  products: [
    {
      id: 'teste',
      width: 11,
      height: 17,
      length: 11,
      weight: 0.3,
      insurance_value: 10.1,
      quantity: 1,
    },
  ],
};

/** Valor em reais, em texto ("37.79") ou número: até 2 casas. */
const REAIS = /^\d{1,9}(\.\d{1,2})?$/;
/** Número decimal não negativo, em texto ("0.30") ou número. */
const DECIMAL = /^\d{1,9}(\.\d{1,6})?$/;

const reaisSchema = z
  .union([z.string(), z.number()])
  .transform((valor) => String(valor))
  .pipe(z.string().regex(REAIS))
  .transform(centavos);

const decimalSchema = z
  .union([z.string(), z.number()])
  .transform((valor) => String(valor))
  .pipe(z.string().regex(DECIMAL))
  .transform(Number);

const pacoteSchema = z.object({
  dimensions: z.object({ height: decimalSchema, width: decimalSchema, length: decimalSchema }),
  weight: decimalSchema,
  insurance_value: reaisSchema.optional(),
  products: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1).max(64)),
        quantity: z.int().min(1),
      }),
    )
    .max(200)
    .optional(),
});

/** Um serviço que atende (os que trazem `error` saem antes). */
const servicoSchema = z.object({
  id: z.int().min(0),
  name: z.string().min(1).max(200),
  custom_price: reaisSchema.pipe(z.int().max(MAX_VALOR_FRETE_CENTAVOS)),
  custom_delivery_time: z.int().min(0).max(365),
  company: z.object({ name: z.string().min(1).max(200) }).optional(),
  packages: z.array(pacoteSchema).max(100).optional(),
});

/** "37.79" (ou "37.7", "37") em centavos, sem passar por ponto flutuante. */
function centavos(reais: string): number {
  const [inteiro = '0', fracao = ''] = reais.split('.');
  return Number(inteiro) * 100 + Number(fracao.padEnd(2, '0'));
}

/** Medida em mm para cm, arredondando para cima (a caixa nunca fica menor que o produto). */
const cm = (mm: number) => Math.ceil(mm / 10);

/**
 * Adaptador do Melhor Envio com os tokens de uma loja: teste de conexão (fatia 8a), cotação
 * (fatia 8c) e etiquetas (fatia 8d; docs/integracoes/melhor-envio.md).
 */
export class ProvedorFreteMelhorEnvio implements ProvedorFrete {
  readonly nome = 'melhor_envio';
  readonly etiquetas: OperacoesEtiqueta;

  constructor(
    private readonly cliente: ClienteMelhorEnvio,
    private readonly credenciais: CredenciaisMelhorEnvio,
    private readonly log: LogMelhorEnvio,
  ) {
    this.etiquetas = new EtiquetasMelhorEnvio(cliente, credenciais, log);
  }

  /**
   * Uma cotação: usa a permissão de que a loja precisa e não traz dado pessoal (ao contrário de
   * GET /me).
   */
  async testarConexao(): Promise<void> {
    await this.cliente.post(
      this.credenciais.accessToken,
      CAMINHO_COTACAO,
      COTACAO_DE_TESTE,
      z.array(z.unknown()),
    );
  }

  /**
   * Cotação por produtos: o Melhor Envio monta os pacotes. Serviços com `error` (não atendem o CEP
   * ou o pacote) e fora do formato saem da lista; os demais viram opções.
   */
  async cotar({ origemCep, destinoCep, itens }: PedidoCotacao): Promise<OpcaoCotada[]> {
    // Problemas da loja, não do comprador: falha sem repetição, sem chamar o provedor.
    if (!origemCep) {
      throw new ErroProvedorFrete('remetente_incompleto', 'Loja sem endereço de origem.', false);
    }
    const products = itens.map((item) => {
      const { pesoG, alturaMm, larguraMm, comprimentoMm } = item;
      if (pesoG === null || alturaMm === null || larguraMm === null || comprimentoMm === null) {
        throw new ErroProvedorFrete('medidas_incompletas', 'Produto sem peso ou medida.', false);
      }
      return {
        id: item.variacaoId,
        width: cm(larguraMm),
        height: cm(alturaMm),
        length: cm(comprimentoMm),
        weight: pesoG / 1000,
        insurance_value: item.precoUnitarioCentavos / 100,
        quantity: item.quantidade,
      };
    });
    const resposta = await this.cliente.post(
      this.credenciais.accessToken,
      CAMINHO_COTACAO,
      { from: { postal_code: origemCep }, to: { postal_code: destinoCep }, products },
      z.array(z.unknown()).max(200),
    );
    const cotados = new Set(itens.map((i) => i.variacaoId));
    const opcoes: OpcaoCotada[] = [];
    for (const item of resposta) {
      if (typeof item === 'object' && item !== null && 'error' in item && item.error) continue;
      const lido = servicoSchema.safeParse(item);
      if (!lido.success) {
        // Só os caminhos dos campos, nunca os valores.
        const campos = lido.error.issues.slice(0, 5).map((p) => p.path.join('.'));
        this.log.warn(
          { caminho: CAMINHO_COTACAO, campos },
          'serviço do Melhor Envio fora do formato',
        );
        continue;
      }
      const servico = lido.data;
      if (servico.custom_price === 0) {
        // Pode ser regra da conta do lojista (frete grátis), mas vale saber.
        this.log.warn(
          { caminho: CAMINHO_COTACAO, servico: servico.id },
          'serviço com frete zerado',
        );
      }
      opcoes.push({
        id: String(servico.id),
        nome: servico.name,
        transportadora: servico.company?.name ?? null,
        prazoDias: servico.custom_delivery_time,
        valorCentavos: servico.custom_price,
        volumes: (servico.packages ?? []).map((pacote): VolumeFrete => ({
          alturaCm: pacote.dimensions.height,
          larguraCm: pacote.dimensions.width,
          comprimentoCm: pacote.dimensions.length,
          pesoKg: pacote.weight,
          valorDeclaradoCentavos: pacote.insurance_value ?? 0,
          // Só as variações cotadas: a etiqueta (8d) lê estes ids.
          produtos: (pacote.products ?? [])
            .filter((p) => cotados.has(p.id))
            .map((p) => ({ id: p.id, quantidade: p.quantity })),
        })),
      });
    }
    return opcoes;
  }
}
