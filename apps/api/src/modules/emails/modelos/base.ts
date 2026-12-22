/** Peças comuns dos modelos: funções puras, HTML com estilos em linha e escape de todo valor. */

export interface ConteudoEmail {
  assunto: string;
  html: string;
  texto: string;
}

/** O que os modelos do pedido recebem. Nada do comprador: nem nome, CPF, telefone ou endereço. */
export interface DadosEmailPedido {
  lojaNome: string;
  /** E-mail público da loja; null: ela não informou. */
  contato: string | null;
  numero: number;
  itens: {
    produtoNome: string;
    variacaoDescricao: string;
    quantidade: number;
    totalCentavos: number;
  }[];
  freteCentavos: number;
  totalCentavos: number;
}

const formatoReais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatoDataHora = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

export const reais = (centavos: number) => formatoReais.format(centavos / 100);
export const dataHora = (data: Date) => `${formatoDataHora.format(data)} (horário de Brasília)`;

const ENTIDADES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const escapar = (valor: string) => valor.replace(/[&<>"']/g, (c) => ENTIDADES[c]!);

/** Uma linha só: sem quebras, caracteres de controle ou invisíveis (inclusive os de direção). */
export const umaLinha = (valor: string) =>
  valor
    .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Nome da loja para o remetente e o assunto: também sem aspas, `<`, `>` e barra invertida. */
export function nomeNoCabecalho(lojaNome: string): string {
  const limpo = umaLinha(lojaNome.replace(/["<>\\]/g, ' '));
  return [...limpo].slice(0, 60).join('').trim() || 'Loja';
}

/** `"<nome da loja>" <endereço da plataforma>`. */
export const remetenteDaLoja = (lojaNome: string, endereco: string) =>
  `"${nomeNoCabecalho(lojaNome)}" <${endereco}>`;

const rodape = (contato: string | null) => [
  'Para acompanhar o pedido, abra a página dele no mesmo navegador em que você comprou.',
  contato
    ? `Para falar com a loja, responda a este e-mail ou escreva para ${contato}.`
    : 'Este e-mail não recebe respostas.',
  'Se você não fez esta compra, ignore esta mensagem.',
];

const TEXTO = 'margin:0 0 16px;font-size:16px;line-height:24px;color:#27272a';
const CELULA = 'padding:10px 0;border-top:1px solid #e4e4e7;font-size:15px;line-height:22px';

export const paragrafo = (texto: string) => `<p style="${TEXTO}">${escapar(texto)}</p>`;

/** Quem chama confere que a URL é https. */
export const botao = (url: string, rotulo: string) =>
  `<p style="margin:0 0 16px"><a href="${escapar(url)}" style="display:inline-block;padding:14px 24px;background:#18181b;border-radius:6px;font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none">${escapar(rotulo)}</a></p>`;

function tabelaDoPedido(dados: DadosEmailPedido): string {
  const linha = (rotulo: string, valor: string, extra = '') =>
    `<tr><td style="${CELULA};color:#27272a;word-break:break-word${extra}">${rotulo}</td>` +
    `<td align="right" valign="top" style="${CELULA};padding-left:12px;color:#27272a;white-space:nowrap${extra}">${escapar(valor)}</td></tr>`;
  const itens = dados.itens.map((item) => {
    const variacao = umaLinha(item.variacaoDescricao);
    return linha(
      `${item.quantidade} × ${escapar(umaLinha(item.produtoNome))}` +
        (variacao
          ? `<br><span style="font-size:14px;color:#52525b">${escapar(variacao)}</span>`
          : ''),
      reais(item.totalCentavos),
    );
  });
  return (
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 24px">' +
    itens.join('') +
    linha('Frete', reais(dados.freteCentavos)) +
    linha('Total', reais(dados.totalCentavos), ';font-weight:bold') +
    '</table>'
  );
}

function textoDoPedido(dados: DadosEmailPedido): string {
  return [
    ...dados.itens.map((item) => {
      const variacao = umaLinha(item.variacaoDescricao);
      return `${item.quantidade} x ${umaLinha(item.produtoNome)}${variacao ? ` (${variacao})` : ''}: ${reais(item.totalCentavos)}`;
    }),
    `Frete: ${reais(dados.freteCentavos)}`,
    `Total: ${reais(dados.totalCentavos)}`,
  ].join('\n');
}

interface Bloco {
  /** Já escapado. */
  html: string;
  texto: string;
}

/** E-mail do pedido: os blocos próprios do tipo, o pedido e o rodapé da loja. */
export function montarEmail(
  dados: DadosEmailPedido,
  partes: { assunto: string; titulo: string; blocos: Bloco[] },
): ConteudoEmail {
  const pedido: Bloco = {
    html: `<h2 style="margin:24px 0 0;font-size:16px;line-height:24px;color:#18181b">Pedido nº ${dados.numero}</h2>\n${tabelaDoPedido(dados)}`,
    texto: `Pedido nº ${dados.numero}\n${textoDoPedido(dados)}`,
  };
  return montarMoldura({
    ...partes,
    marca: umaLinha(dados.lojaNome) || 'Loja',
    blocos: [...partes.blocos, pedido],
    rodape: rodape(dados.contato),
  });
}

/** Moldura comum a todos os e-mails: `marca` é quem assina (a loja ou a plataforma). */
export function montarMoldura(partes: {
  assunto: string;
  marca: string;
  titulo: string;
  blocos: Bloco[];
  rodape: string[];
}): ConteudoEmail {
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapar(partes.titulo)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;font-family:Arial,Helvetica,sans-serif">
<tr><td style="padding:24px">
<p style="margin:0 0 16px;font-size:14px;line-height:20px;color:#52525b;word-break:break-word">${escapar(partes.marca)}</p>
<h1 style="margin:0 0 16px;font-size:22px;line-height:28px;color:#18181b">${escapar(partes.titulo)}</h1>
${partes.blocos.map((bloco) => bloco.html).join('\n')}
${partes.rodape.map((linha) => `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:#52525b;word-break:break-word">${escapar(linha)}</p>`).join('\n')}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  const texto = [
    partes.marca,
    partes.titulo,
    ...partes.blocos.map((bloco) => bloco.texto),
    partes.rodape.join('\n'),
  ].join('\n\n');
  return { assunto: partes.assunto, html, texto };
}
