import { describe, expect, it } from 'vitest';
import { avisoLojista, type FatoPedido } from '../modelos/avisos-lojista.js';
import { nomeNoCabecalho, remetenteDaLoja } from '../modelos/base.js';
import { conviteDono } from '../modelos/convite-dono.js';
import { type DadosPedidoCancelado, pedidoCancelado } from '../modelos/pedido-cancelado.js';
import { pedidoEntregue } from '../modelos/pedido-entregue.js';
import { pedidoEnviado } from '../modelos/pedido-enviado.js';
import { pedidoExpirado } from '../modelos/pedido-expirado.js';
import { pedidoPago } from '../modelos/pedido-pago.js';
import { type DadosPedidoRecebido, pedidoRecebido } from '../modelos/pedido-recebido.js';
import { redefinirSenha } from '../modelos/redefinir-senha.js';
import { senhaAlterada } from '../modelos/senha-alterada.js';
import type { DadosEntrega } from '../modelos/rastreio.js';

const PIX = '00020126580014br.gov.bcb.pix<teste>&6304ABCD';

const dados = (extra: Partial<DadosPedidoRecebido> = {}): DadosPedidoRecebido => ({
  lojaNome: 'Loja Aurora',
  contato: null,
  numero: 42,
  itens: [
    {
      produtoNome: 'Vestido midi',
      variacaoDescricao: 'Azul / M',
      quantidade: 2,
      totalCentavos: 25_980,
    },
  ],
  freteCentavos: 2_000,
  totalCentavos: 27_980,
  metodo: 'pix',
  // 01:30 UTC do dia 22 ainda é dia 21 em São Paulo.
  prazo: new Date('2026-12-22T01:30:00Z'),
  pixCopiaCola: PIX,
  urlPagamento: null,
  ...extra,
});

const entrega = (extra: Partial<DadosEntrega> = {}): DadosEntrega => ({
  ...dados(),
  transportadora: 'Correios',
  rastreios: [{ codigo: 'AA1BR', url: 'https://rastreio.exemplo/AA1BR' }],
  parcial: false,
  ...extra,
});

const cancelado = (extra: Partial<DadosPedidoCancelado> = {}): DadosPedidoCancelado => ({
  ...dados(),
  jaDevolvido: false,
  ...extra,
});

/** O Intl usa espaço não separável depois do R$. */
const semNbsp = (texto: string) => texto.replace(/\u00a0/g, ' ');

describe('modelos dos e-mails do pedido', () => {
  // Um job que repete com outro corpo é recusado pelo Resend: mudar a moldura precisa ser de propósito.
  it.each([
    ['recebido (Pix)', () => pedidoRecebido(dados({ contato: 'oi@aurora.exemplo' }))],
    [
      'recebido (cartão)',
      () =>
        pedidoRecebido(
          dados({ metodo: 'cartao', pixCopiaCola: null, urlPagamento: 'https://p.exemplo/1' }),
        ),
    ],
    ['pago', () => pedidoPago(dados())],
    ['expirado', () => pedidoExpirado(dados())],
    ['enviado', () => pedidoEnviado(entrega({ parcial: true }))],
    ['entregue', () => pedidoEntregue(entrega())],
    ['cancelado', () => pedidoCancelado(cancelado({ metodo: 'cartao' }))],
  ])('%s: corpo inteiro igual ao gravado', (_nome, montar) => {
    expect(montar()).toMatchSnapshot();
  });

  it('recebido com Pix: itens, frete, total, prazo em São Paulo e o código escapado no HTML', () => {
    const { assunto, html, texto } = pedidoRecebido(dados());
    expect(assunto).toBe('Recebemos o pedido nº 42 na Loja Aurora');
    for (const trecho of ['Vestido midi', 'Azul / M', 'R$ 259,80', 'R$ 20,00', 'R$ 279,80']) {
      expect(semNbsp(html), trecho).toContain(trecho);
      expect(semNbsp(texto), trecho).toContain(trecho);
    }
    expect(texto).toMatch(/21\/12\/2026,? 22:30 \(horário de Brasília\)/);
    expect(texto).toContain(PIX);
    expect(html).toContain('br.gov.bcb.pix&lt;teste&gt;&amp;6304ABCD');
    expect(html).not.toContain('Pagar com cartão');
  });

  it('recebido com cartão: botão da fatura; sem fatura, manda voltar à página', () => {
    const cartao = dados({ metodo: 'cartao', pixCopiaCola: null });
    const url = 'https://www.asaas.com/i/abc?a=1&b="x"';
    const com = pedidoRecebido({ ...cartao, urlPagamento: url });
    expect(com.html).toContain('href="https://www.asaas.com/i/abc?a=1&amp;b=&quot;x&quot;"');
    expect(com.texto).toContain(url);
    for (const urlPagamento of [null, 'javascript:alert(1)']) {
      const sem = pedidoRecebido({ ...cartao, urlPagamento });
      expect(sem.html).not.toContain('<a ');
      expect(sem.texto).toContain('volte à página do pedido');
      expect(sem.texto).not.toContain('javascript');
    }
  });

  it('pago: confirma, sem código nem link de pagamento', () => {
    const { assunto, html, texto } = pedidoPago(dados());
    expect(assunto).toBe('Pagamento confirmado: pedido nº 42 na Loja Aurora');
    expect(html).not.toContain('<a ');
    expect(texto).not.toContain(PIX);
    expect(texto).toContain('Se você não fez esta compra');
  });

  it('expirado: Pix e cartão, sem código nem link, e sem dizer que nada foi cobrado', () => {
    const pix = pedidoExpirado(dados());
    expect(pix.assunto).toBe('O prazo de pagamento acabou: pedido nº 42 na Loja Aurora');
    expect(pix.texto).toContain('Não use mais o código Pix');
    expect(pix.texto).toContain('Se você já pagou, não pague de novo');
    expect(pix.texto).not.toContain(PIX);
    expect(pix.html).not.toContain('<a ');
    expect(pix.texto).not.toMatch(/cobrad/);
    const cartao = pedidoExpirado(dados({ metodo: 'cartao' }));
    expect(cartao.texto).toContain('Não use mais a fatura');
    expect(cartao.texto).not.toContain('Pix');
  });

  it('enviado: um link por código; sem código, diz que ele aparece depois; parcial', () => {
    const um = pedidoEnviado(entrega());
    expect(um.assunto).toBe('Pedido enviado: nº 42 na Loja Aurora');
    expect(um.texto).toContain('Transportadora: Correios');
    expect(um.texto).toContain('Código de rastreio: AA1BR\nhttps://rastreio.exemplo/AA1BR');
    expect(um.html).toContain('href="https://rastreio.exemplo/AA1BR"');
    expect(um.texto).not.toContain('parte');

    const varios = pedidoEnviado(
      entrega({
        parcial: true,
        rastreios: ['AA1BR', 'BB2BR'].map((codigo) => ({
          codigo,
          url: `https://r.exemplo/${codigo}`,
        })),
      }),
    );
    expect(varios.html.match(/<a /g)).toHaveLength(2);
    expect(varios.texto).toContain('Uma parte do seu pedido foi enviada');

    const nenhum = pedidoEnviado(entrega({ rastreios: [], transportadora: null }));
    expect(nenhum.texto).toContain('ainda não está disponível');
    expect(nenhum.texto).not.toContain('Transportadora');
    expect(nenhum.html).not.toContain('<a ');
  });

  it('entregue: inteiro ou só uma parte', () => {
    const inteiro = pedidoEntregue(entrega());
    expect(inteiro.assunto).toBe('Pedido entregue: nº 42 na Loja Aurora');
    expect(inteiro.texto).toContain('O seu pedido foi entregue');
    expect(pedidoEntregue(entrega({ parcial: true })).texto).toContain(
      'Uma parte do seu pedido foi entregue',
    );
  });

  it('cancelado: valor pedido de volta sem data; prazo da fatura só no cartão', () => {
    const pix = pedidoCancelado(cancelado());
    expect(pix.assunto).toBe('Pedido cancelado: nº 42 na Loja Aurora');
    expect(semNbsp(pix.texto)).toContain('A devolução do valor total, R$ 279,80, foi pedida');
    expect(pix.texto).not.toContain('fatura');
    expect(pix.texto).not.toContain(PIX);
    expect(pix.html).not.toContain('<a ');
    expect(pedidoCancelado(cancelado({ metodo: 'cartao' })).texto).toContain('até 10 dias úteis');
    const voltou = pedidoCancelado(cancelado({ metodo: 'cartao', jaDevolvido: true }));
    expect(voltou.texto).toContain('já tinha sido devolvido');
    expect(voltou.texto).not.toMatch(/foi pedida|fatura/);
  });

  it('transportadora com HTML e quebra de linha sai escapada; link que não é https não vira link', () => {
    const mau = entrega({
      transportadora: 'X\r\n<img src=x>',
      rastreios: [{ codigo: '<b>1</b>', url: 'javascript:alert(1)' }],
    });
    for (const { html, texto } of [pedidoEnviado(mau), pedidoEntregue(mau)]) {
      expect(html).toContain('Transportadora: X &lt;img src=x&gt;');
      expect(html).toContain('&lt;b&gt;1&lt;/b&gt;');
      expect(html).not.toMatch(/<img|<b>|<a |javascript/);
      expect(texto).toContain('Transportadora: X <img src=x>');
      expect(texto).not.toContain('javascript');
    }
  });

  it('HTML no nome da loja, do produto e da variação sai escapado', () => {
    const mau = '<img src=x onerror="alert(1)">';
    const entrada = dados({
      lojaNome: mau,
      itens: [{ produtoNome: mau, variacaoDescricao: mau, quantidade: 1, totalCentavos: 1 }],
    });
    for (const { html } of [
      pedidoRecebido(entrada),
      pedidoPago(entrada),
      pedidoExpirado(entrada),
      pedidoEnviado({ ...entrega(), ...entrada }),
      pedidoEntregue({ ...entrega(), ...entrada }),
      pedidoCancelado(cancelado(entrada)),
    ]) {
      expect(html).not.toContain('<img');
      expect(html.match(/&lt;img src=x onerror=&quot;/g)).toHaveLength(3);
    }
  });

  it('rodapé: com contato, dá para responder; sem contato, diz que não recebe respostas', () => {
    const sem = pedidoPago(dados());
    const com = pedidoPago(dados({ contato: "d'avila&cia@aurora.exemplo" }));
    for (const parte of ['html', 'texto'] as const) {
      expect(sem[parte]).toContain('Este e-mail não recebe respostas.');
      expect(sem[parte]).not.toContain('falar com a loja');
      expect(com[parte]).not.toContain('não recebe respostas');
    }
    expect(com.texto).toContain(
      "responda a este e-mail ou escreva para d'avila&cia@aurora.exemplo.",
    );
    expect(com.html).toContain('escreva para d&#39;avila&amp;cia@aurora.exemplo.');
  });

  it('remetente e assunto: sem quebra de linha, aspas, < > nem caractere invisível', () => {
    const mau = 'Loja\r\nBcc: x@y.z "A" <golpe@z.com>\\ \u202eB';
    expect(remetenteDaLoja(mau, 'pedidos@plataforma.test')).toBe(
      '"Loja Bcc: x@y.z A golpe@z.com B" <pedidos@plataforma.test>',
    );
    // eslint-disable-next-line no-control-regex
    expect(pedidoPago(dados({ lojaNome: mau })).assunto).not.toMatch(/[\x00-\x1f"<>\u202e]/);
    expect(nomeNoCabecalho('"<>"')).toBe('Loja');
    expect([...nomeNoCabecalho('👗'.repeat(120))]).toHaveLength(60);
  });
});

describe('convite do dono', () => {
  it('assina como a plataforma, com link e prazo, e escapa o nome da loja', () => {
    const link = 'https://painel.exemplo/definir-senha#convite=abc';
    const { assunto, html, texto } = conviteDono({
      plataforma: 'Plataforma',
      lojaNome: 'Ana & <b>Cia</b>\r\nBcc: x@y.z',
      link,
      expiraEm: new Date('2026-12-25T15:00:00Z'),
    });
    expect(assunto).not.toMatch(/[\r\n<>]/);
    expect(html).toContain(`href="${link}"`);
    expect(html).toContain('Ana &amp; &lt;b&gt;Cia&lt;/b&gt;');
    expect(html).not.toContain('<b>');
    expect(texto).toMatch(/^Plataforma\n/);
    expect(texto).toContain(link);
    expect(texto).toMatch(/25\/12\/2026,? 12:00/);
    expect(texto).not.toContain('Pedido');
  });
});

describe('senha do lojista', () => {
  it('redefinir: link, vencimento e o que fazer se não foi você', () => {
    const link = 'https://painel.exemplo/redefinir-senha#token=abc';
    const { assunto, html, texto } = redefinirSenha({
      plataforma: 'Plataforma <b>X</b>',
      link,
      expiraEm: new Date('2026-12-25T15:00:00Z'),
    });
    expect(assunto).toBe('Crie uma senha nova para o painel');
    expect(html).toContain(`href="${link}"`);
    expect(html).not.toContain('<b>');
    expect(texto).toContain(link);
    expect(texto).toMatch(/25\/12\/2026,? 12:00/);
    expect(texto).toContain('Se não foi você quem pediu, ignore');
  });

  it('alterada: data e orientação, sem nenhum link', () => {
    const { html, texto } = senhaAlterada({
      plataforma: 'Plataforma',
      alteradaEm: new Date('2026-12-25T15:00:00Z'),
    });
    expect(texto).toMatch(/foi alterada em 25\/12\/2026,? 12:00/);
    expect(texto).toContain('"Esqueci a senha"');
    expect(html).not.toMatch(/<a |https?:/);
  });
});

describe('avisos ao lojista', () => {
  const link = 'https://painel.exemplo/pedidos/detalhe?id=p1&loja=l1';
  const montar = (fato: FatoPedido, lojaNome = 'Loja Aurora') =>
    avisoLojista({ plataforma: 'Plataforma', lojaNome, numero: 42, link, fato });
  const valorCentavos = 27_980;
  const divergente = { aviso: 'pagamento_divergente', cobradoCentavos: 30_000 } as const;
  const casos: [string, FatoPedido][] = [
    ['pedido pago', { aviso: 'pedido_pago', valorCentavos }],
    ['divergente (valor)', { ...divergente, motivo: 'valor', valorCentavos }],
    ['divergente (encerrado)', { ...divergente, motivo: 'pedido_encerrado', valorCentavos }],
    ['divergente (sem saldo)', { ...divergente, motivo: 'sem_saldo', valorCentavos }],
    ['contestação aberta', { aviso: 'contestacao_aberta', valorCentavos }],
    ['contestação ganha', { aviso: 'contestacao_encerrada', desfecho: 'ganha', valorCentavos }],
    ['contestação perdida', { aviso: 'contestacao_encerrada', desfecho: 'perdida', valorCentavos }],
    ['estornado fora', { aviso: 'estornado_fora', pedidoPago: true, valorCentavos }],
    ['estornado fora, não pago', { aviso: 'estornado_fora', pedidoPago: false, valorCentavos }],
    ['devolução que falhou', { aviso: 'estorno_falhou', valorCentavos }],
    ['etiqueta com falha', { aviso: 'etiqueta_falhou' }],
    ['não entregue', { aviso: 'nao_entregue' }],
  ];

  it.each(casos)('%s: assunto e texto iguais aos gravados', (_nome, fato) => {
    const { assunto, texto } = montar(fato);
    expect(semNbsp(`${assunto}\n---\n${texto}`)).toMatchSnapshot();
  });

  it.each(casos)('%s: link, valor e nome da loja escapado', (_nome, fato) => {
    const { assunto, html, texto } = montar(fato, 'Ana & <b>Cia</b>\r\nBcc: x@y.z');
    expect(assunto).not.toMatch(/[\r\n<>]/);
    expect(html).toContain('href="https://painel.exemplo/pedidos/detalhe?id=p1&amp;loja=l1"');
    expect(texto).toContain(link);
    expect(html).toContain('Ana &amp; &lt;b&gt;Cia&lt;/b&gt;');
    expect(html).not.toContain('<b>');
    if ('valorCentavos' in fato) expect(semNbsp(html)).toContain('R$ 279,80');
  });

  it('frete desconectado: fala da loja, sem pedido, e leva às integrações', () => {
    const { assunto, html, texto } = avisoLojista({
      plataforma: 'Plataforma',
      lojaNome: 'Loja Aurora',
      numero: null,
      link: 'https://painel.exemplo/integracoes?loja=l1',
      fato: { aviso: 'frete_desconectado' },
    });
    expect(`${assunto}\n---\n${texto}`).toMatchSnapshot();
    expect(html).toContain('href="https://painel.exemplo/integracoes?loja=l1"');
    expect(html).toContain('Abrir as integrações');
  });

  it.each(['loja_suspensa', 'loja_reativada'] as const)('%s: só o dono, sem o motivo', (aviso) => {
    const link = 'https://painel.exemplo/pedidos?loja=l1';
    const { assunto, html, texto } = avisoLojista({
      plataforma: 'Plataforma',
      lojaNome: 'Loja Aurora',
      numero: null,
      link,
      fato: { aviso },
    });
    expect(`${assunto}\n---\n${texto}`).toMatchSnapshot();
    expect(texto).toContain('porque é dono desta loja');
    // Suspensa, o painel está fechado: sem botão nem link.
    expect(html.includes('href=')).toBe(aviso === 'loja_reativada');
    expect(texto.includes(link)).toBe(aviso === 'loja_reativada');
    expect(texto).not.toMatch(/motivo|fraude|termos/i);
  });
});
