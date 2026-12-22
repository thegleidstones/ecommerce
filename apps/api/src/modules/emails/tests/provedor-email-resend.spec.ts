import { inspect } from 'node:util';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CHAVE_RESEND_FALSA, ResendFalso } from '../../../../test/apoio/resend-falso.js';
import { ErroProvedorEmail, type MensagemEmail } from '../provedor-email.js';
import { ProvedorEmailResend } from '../provedor-email-resend.js';

const PARA = 'comprador-secreto@exemplo.com';

let resend: ResendFalso;
let logs: { nivel: string; dados: unknown; texto: string }[];

beforeAll(async () => {
  resend = await ResendFalso.iniciar();
});
afterAll(() => resend?.fechar());
afterEach(() => resend.limpar());

function provedor(extra: { chaveApi?: string; timeoutMs?: number; url?: string } = {}) {
  logs = [];
  return new ProvedorEmailResend({
    url: resend.url,
    chaveApi: CHAVE_RESEND_FALSA,
    timeoutMs: 2_000,
    log: {
      warn: (dados, texto) => logs.push({ nivel: 'warn', dados, texto }),
      error: (dados, texto) => logs.push({ nivel: 'error', dados, texto }),
    },
    ...extra,
  });
}

const mensagem = (extra: Partial<MensagemEmail> = {}): MensagemEmail => ({
  chaveIdempotencia: randomUUID(),
  tipo: 'pedido_pago',
  remetente: '"Aurora" <pedidos@plataforma.test>',
  para: PARA,
  responderPara: null,
  assunto: 'Assunto',
  html: '<p>Oi</p>',
  texto: 'Oi',
  etiquetas: { loja: 'loja-1', email: 'email-1' },
  ...extra,
});

/** Erro normalizado, um log só, e nem o destinatário nem a chave de API em nenhum dos dois. */
async function esperarErro(
  promessa: Promise<unknown>,
  esperado: { codigo: string; repetivel: boolean },
  nivel = 'warn',
) {
  const erro = await promessa.then(
    () => null,
    (e: unknown) => e,
  );
  expect(erro).toBeInstanceOf(ErroProvedorEmail);
  expect(erro).toMatchObject(esperado);
  expect((erro as Error).cause).toBeUndefined();
  expect(logs.map((l) => l.nivel)).toEqual([nivel]);
  const visivel = inspect([erro, logs], { depth: 10 });
  expect(visivel).not.toContain(PARA);
  expect(visivel).not.toContain(CHAVE_RESEND_FALSA);
}

describe('ProvedorEmailResend', () => {
  it('envia no formato da API, com a chave de idempotência e o User-Agent', async () => {
    const m = mensagem();
    const { idExterno } = await provedor().enviar(m);
    expect(resend.emails).toEqual([
      {
        id: idExterno,
        chave: m.chaveIdempotencia,
        from: m.remetente,
        to: [PARA],
        subject: m.assunto,
        html: m.html,
        text: m.texto,
        tags: [
          { name: 'loja', value: 'loja-1' },
          { name: 'email', value: 'email-1' },
        ],
      },
    ]);
    expect(resend.chamadas[0]!.userAgent).toBeTruthy();
    expect(logs).toEqual([]);
  });

  it('com contato da loja, manda reply_to; sem contato, o campo não existe', async () => {
    await provedor().enviar(mensagem({ responderPara: 'contato@aurora.exemplo' }));
    await provedor().enviar(mensagem());
    expect(resend.emails[0]!.reply_to).toEqual(['contato@aurora.exemplo']);
    expect(resend.emails[1]).not.toHaveProperty('reply_to');
  });

  it('repetir com a mesma chave não envia de novo, mesmo com o corpo mudado', async () => {
    const m = mensagem();
    const { idExterno } = await provedor().enviar(m);
    await expect(provedor().enviar(m)).resolves.toEqual({ idExterno });
    await expect(provedor().enviar({ ...m, assunto: 'Outro' })).resolves.toEqual({
      idExterno: null,
    });
    expect(resend.emails).toHaveLength(1);
  });

  it.each([
    [409, 'concurrent_idempotent_requests', 'envio_em_andamento'],
    [429, 'rate_limit_exceeded', 'limite'],
    [500, 'application_error', 'provedor_indisponivel'],
    [503, 'service_unavailable', 'provedor_indisponivel'],
  ])('%i %s: repetível', async (status, nome, codigo) => {
    resend.falharCom(status, nome);
    await esperarErro(provedor().enviar(mensagem()), { codigo, repetivel: true });
  });

  it.each([400, 404, 422])('%i: não repetível', async (status) => {
    resend.falharCom(status, 'validation_error');
    await esperarErro(provedor().enviar(mensagem()), {
      codigo: 'requisicao_recusada',
      repetivel: false,
    });
  });

  it('401 e 403: credenciais inválidas, não repetível, com log de erro', async () => {
    const esperado = { codigo: 'credenciais_invalidas', repetivel: false };
    await esperarErro(
      provedor({ chaveApi: 're_outra-chave' }).enviar(mensagem()),
      esperado,
      'error',
    );
    resend.falharCom(403, 'validation_error');
    await esperarErro(provedor().enviar(mensagem()), esperado, 'error');
  });

  it('2xx ilegível, sem id ou grande demais: repetível', async () => {
    for (const texto of ['<html>', '{}', '{"id":"com espaço"}', 'x'.repeat(20_000)]) {
      resend.responderCru(texto);
      await esperarErro(provedor().enviar(mensagem()), {
        codigo: 'resposta_invalida',
        repetivel: true,
      });
    }
  });

  it('tempo esgotado e rede fora: repetível', async () => {
    const esperado = { codigo: 'provedor_indisponivel', repetivel: true };
    resend.atrasar(300);
    await esperarErro(provedor({ timeoutMs: 50 }).enviar(mensagem()), esperado);
    await esperarErro(provedor({ url: 'http://127.0.0.1:1' }).enviar(mensagem()), esperado);
  });

  it('o nome de erro fora do formato não vai ao log', async () => {
    resend.falharCom(422, `inválido: ${PARA}`);
    await esperarErro(provedor().enviar(mensagem()), {
      codigo: 'requisicao_recusada',
      repetivel: false,
    });
  });
});
