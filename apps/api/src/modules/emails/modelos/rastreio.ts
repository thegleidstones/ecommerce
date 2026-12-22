import type { EnvioComprador } from '@ecommerce/contratos';
import { botao, type DadosEmailPedido, paragrafo, umaLinha } from './base.js';

/** O que os e-mails de envio e de entrega recebem além do pedido. */
export interface DadosEntrega extends DadosEmailPedido {
  transportadora: string | null;
  rastreios: EnvioComprador['rastreios'];
  /** Falta volume: ainda não postado ou cancelado. */
  parcial: boolean;
}

/** Transportadora e, por código, o link da página pública de rastreio (só https). */
export function blocosRastreio(
  dados: Pick<DadosEntrega, 'transportadora' | 'rastreios'>,
): { html: string; texto: string }[] {
  const blocos: { html: string; texto: string }[] = [];
  const transportadora = umaLinha(dados.transportadora ?? '');
  if (transportadora) {
    const linha = `Transportadora: ${transportadora}`;
    blocos.push({ html: paragrafo(linha), texto: linha });
  }
  for (const rastreio of dados.rastreios) {
    const linha = `Código de rastreio: ${umaLinha(rastreio.codigo)}`;
    const url = rastreio.url.startsWith('https://') ? rastreio.url : null;
    blocos.push({
      html: paragrafo(linha) + (url ? botao(url, 'Acompanhar a entrega') : ''),
      texto: url ? `${linha}\n${url}` : linha,
    });
  }
  return blocos;
}
