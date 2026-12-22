import { Writable } from 'node:stream';
import { setTimeout as esperar } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { fastify } from 'fastify';
import { describe, expect, it } from 'vitest';
import { ContextoRequisicao } from '../contexto/contexto.js';
import { criarLogger, LoggerPino } from './logger.js';

function capturar() {
  const linhas: Record<string, unknown>[] = [];
  const destino = new Writable({
    write(pedaco: Buffer, _codificacao, pronto) {
      linhas.push(JSON.parse(pedaco.toString()) as Record<string, unknown>);
      pronto();
    },
  });
  return {
    linhas,
    logger: criarLogger({ LOG_LEVEL: 'info', APP_VERSION: 'teste' }, 'api', destino),
  };
}

describe('logger', () => {
  it('cada log leva a loja e a requisição do próprio contexto, mesmo em paralelo', async () => {
    const { linhas, logger } = capturar();
    const contexto = new ContextoRequisicao();
    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        contexto.executar(
          { requestId: `req-${i}`, tenantId: `loja-${i % 2}`, ator: null, ip: null },
          async () => {
            await esperar(Math.random() * 5);
            logger.info({ i }, 'trabalho');
          },
        ),
      ),
    );
    expect(linhas).toHaveLength(50);
    for (const linha of linhas) {
      const i = linha.i as number;
      expect(linha).toMatchObject({ request_id: `req-${i}`, tenant_id: `loja-${i % 2}` });
    }
  });

  it('fora de contexto não inventa loja', () => {
    const { linhas, logger } = capturar();
    logger.info('sem contexto');
    expect(linhas[0]).not.toHaveProperty('tenant_id');
  });

  it('o log de requisição do Fastify leva o caminho, sem a consulta (pode ser um CPF)', async () => {
    const { linhas, logger } = capturar();
    const servidor = fastify({ loggerInstance: logger });
    servidor.get('/master/lojas', () => ({}));
    await servidor.inject('/master/lojas?busca=529.982.247-25&pagina=1');
    await servidor.close();
    expect(linhas[0]).toMatchObject({ req: { method: 'GET', url: '/master/lojas' } });
    expect(JSON.stringify(linhas)).not.toContain('529.982');
  });

  it('oculta e-mail, documento, cabeçalho de autorização e URLs de banco', () => {
    const { linhas, logger } = capturar();
    logger.info({
      usuario: { email: 'ana@aurora.exemplo', documento: '52998224725' },
      req: { headers: { authorization: 'Bearer segredo' } },
      config: { DATABASE_URL: 'postgres://app:senha@host/db' },
    });
    const texto = JSON.stringify(linhas[0]);
    for (const segredo of ['ana@aurora.exemplo', '52998224725', 'Bearer segredo', 'senha@host']) {
      expect(texto).not.toContain(segredo);
    }
  });

  it('oculta senhas e hashes, na raiz e dentro de objetos', () => {
    const { linhas, logger } = capturar();
    const campos = ['senha', 'senhaAtual', 'senhaNova', 'hashSenha', 'hash_senha'];
    const valores = Object.fromEntries(campos.map((campo) => [campo, `sigilo-${campo}`]));
    logger.info({ ...valores, entrada: valores, contexto: { credencial: valores } });
    expect(JSON.stringify(linhas[0])).not.toContain('sigilo-');
  });

  it('oculta a chave de API e o token do webhook do Asaas, no corpo e no cabeçalho', () => {
    const { linhas, logger } = capturar();
    logger.info({
      integracao: { chaveApi: 'chave-api-secreta', tokenWebhook: 'token-webhook-secreto' },
      chaveApi: 'chave-na-raiz',
      req: { headers: { 'asaas-access-token': 'token-no-cabecalho' } },
    });
    const texto = JSON.stringify(linhas[0]);
    for (const segredo of [
      'chave-api-secreta',
      'token-webhook-secreto',
      'chave-na-raiz',
      'token-no-cabecalho',
    ]) {
      expect(texto).not.toContain(segredo);
    }
  });

  it('oculta tokens, código, state e segredos do Melhor Envio, e o remetente', () => {
    const { linhas, logger } = capturar();
    logger.info({
      code: 'oculto-1',
      corpo: { code: 'oculto-2', state: 'oculto-3', refresh_token: 'oculto-4' },
      credenciais: { accessToken: 'oculto-5' },
      tokens: { accessToken: 'oculto-6', refreshToken: 'oculto-7' },
      aplicativo: { clientSecret: 'oculto-8', client_secret: 'oculto-9' },
      config: { MELHOR_ENVIO_CLIENT_SECRET_PRODUCAO: 'oculto-10' },
      dados: { remetente: { documento: 'oculto-11' } },
      linha: {
        remetenteNome: 'oculto-12',
        remetenteDocumento: 'oculto-13',
        remetenteTelefone: 'oculto-14',
        remetenteEmail: 'oculto-15',
        inscricaoEstadual: 'oculto-16',
      },
    });
    expect(JSON.stringify(linhas[0])).not.toContain('oculto-');
  });

  it('o código de um erro continua visível', () => {
    const { linhas, logger } = capturar();
    logger.info({ err: Object.assign(new Error('falhou'), { code: 'ECONNREFUSED' }) });
    logger.info({ dados: { err: { code: 'ETIMEDOUT' } } });
    expect(linhas[0]).toMatchObject({ err: { code: 'ECONNREFUSED' } });
    expect(linhas[1]).toMatchObject({ dados: { err: { code: 'ETIMEDOUT' } } });
  });

  it('oculta a chave secreta do Turnstile', () => {
    const { linhas, logger } = capturar();
    logger.info({
      TURNSTILE_CHAVE_SECRETA: 'secreta-na-raiz',
      config: { TURNSTILE_CHAVE_SECRETA: 'secreta-na-config' },
      opcoes: { chaveSecreta: 'secreta-na-opcao' },
      corpo: { secret: 'secreta-na-chamada', response: 'secreta-na-resposta' },
    });
    expect(JSON.stringify(linhas[0])).not.toMatch(/secreta-na-/);
  });

  it('oculta a chave do Resend, o destinatário e o corpo do e-mail', () => {
    const { linhas, logger } = capturar();
    logger.info({
      RESEND_CHAVE_API: 'oculto-1',
      config: { RESEND_CHAVE_API: 'oculto-2', RESEND_SEGREDO_WEBHOOK: 'oculto-12' },
      RESEND_SEGREDO_WEBHOOK: 'oculto-13',
      para: 'oculto-3',
      mensagem: { para: 'oculto-4', html: 'oculto-5', texto: 'oculto-6', remetente: 'oculto-7' },
      envio: {
        responderPara: 'oculto-8',
        reply_to: ['oculto-9'],
        emailContato: 'oculto-10',
        contato: 'oculto-11',
      },
    });
    expect(JSON.stringify(linhas[0])).not.toContain('oculto-');
  });

  it('oculta os dados do cliente do pedido', () => {
    const { linhas, logger } = capturar();
    logger.info({
      pedido: { clienteCpf: '52998224725', clienteTelefone: '11987654321', clienteNome: 'Ana' },
      entrada: {
        cliente: { nome: 'Ana Souza' },
        endereco: { logradouro: 'Av. Paulista' },
        verificacaoHumana: 'token-turnstile',
      },
      req: { headers: { 'idempotency-key': '0b8f6c1e-3c1a-4c7e-9a52-1f0e2d3c4b5a' } },
    });
    const texto = JSON.stringify(linhas[0]);
    for (const dado of [
      '52998224725',
      '11987654321',
      'Ana',
      'Paulista',
      'token-turnstile',
      '0b8f6c1e',
    ]) {
      expect(texto).not.toContain(dado);
    }
  });

  it('oculta o cliente do pedido na raiz e em dois níveis, também pelo LoggerPino', () => {
    const { linhas, logger } = capturar();
    const pedido = {
      clienteCpf: '52998224725',
      clienteEmail: 'ana@exemplo.com',
      cpf: '11144477735',
    };
    logger.info(pedido);
    new LoggerPino(logger).log({ pedido });
    const texto = JSON.stringify(linhas);
    for (const dado of ['52998224725', 'ana@exemplo.com', '11144477735']) {
      expect(texto).not.toContain(dado);
    }
  });

  it('erro de banco vai só com o resumo, sem consulta, parâmetros nem detail', () => {
    const { linhas, logger } = capturar();
    const causa = Object.assign(new Error('duplicate key'), {
      code: '23505',
      severity: 'ERROR',
      constraint: 'pedidos_tenant_chave_key',
      detail: 'Failing row contains (52998224725, ana@exemplo.com).',
    });
    const erro = new Error('Failed query: insert ... params: 52998224725,ana@exemplo.com', {
      cause: causa,
    });
    new LoggerPino(logger).error(erro);
    const texto = JSON.stringify(linhas[0]);
    expect(texto).not.toContain('52998224725');
    expect(texto).not.toContain('ana@exemplo.com');
    expect(linhas[0]).toMatchObject({
      erro: { codigo: '23505', restricao: 'pedidos_tenant_chave_key' },
    });
  });
});

describe('LoggerPino pelo Logger do Nest', () => {
  function capturarNest(contexto?: string) {
    const { linhas, logger } = capturar();
    Logger.overrideLogger(new LoggerPino(logger));
    return { linhas, nest: contexto ? new Logger(contexto) : new Logger() };
  }

  for (const nivel of ['warn', 'error'] as const) {
    it(`${nivel} com objeto e texto: texto em msg, objeto em dados e contexto`, () => {
      const { linhas, nest } = capturarNest('MeuServico');
      nest[nivel]({ pedidoId: 'p1' }, 'cobrança recusada');
      expect(linhas[0]).toMatchObject({
        contexto: 'MeuServico',
        dados: { pedidoId: 'p1' },
        msg: 'cobrança recusada',
      });
      expect(linhas[0]).not.toHaveProperty('stack');
    });

    it(`${nivel} com objeto e texto, sem contexto`, () => {
      const { linhas, nest } = capturarNest();
      nest[nivel]({ pedidoId: 'p1' }, 'cobrança recusada');
      expect(linhas[0]).toMatchObject({ dados: { pedidoId: 'p1' }, msg: 'cobrança recusada' });
      expect(linhas[0]).not.toHaveProperty('contexto');
      expect(linhas[0]).not.toHaveProperty('stack');
    });

    it(`${nivel} só com objeto mantém o contexto e não inventa msg`, () => {
      const { linhas, nest } = capturarNest('MeuServico');
      nest[nivel]({ pedidoId: 'p1' });
      expect(linhas[0]).toMatchObject({ contexto: 'MeuServico', dados: { pedidoId: 'p1' } });
      expect(linhas[0]).not.toHaveProperty('msg');
    });

    it(`${nivel} com objeto e texto continua ocultando os campos sensíveis`, () => {
      const { linhas, nest } = capturarNest('MeuServico');
      nest[nivel](
        { email: 'oculto-1', chaveApi: 'oculto-2', pedido: { clienteCpf: 'oculto-3' } },
        'cobrança recusada',
      );
      expect(linhas[0]).toMatchObject({ msg: 'cobrança recusada', dados: { email: '[oculto]' } });
      expect(JSON.stringify(linhas[0])).not.toContain('oculto-');
    });
  }

  it('a stack de verdade sai em stack, com texto ou objeto e com ou sem contexto', () => {
    const stack = new Error('falhou').stack;
    const { linhas, nest } = capturarNest('MeuServico');
    nest.error('falha ao cobrar', stack);
    nest.error({ pedidoId: 'p1' }, 'falha ao cobrar', stack);
    new Logger().error('falha ao cobrar', stack);
    expect(linhas[0]).toMatchObject({ contexto: 'MeuServico', msg: 'falha ao cobrar', stack });
    expect(linhas[1]).toMatchObject({
      contexto: 'MeuServico',
      dados: { pedidoId: 'p1' },
      msg: 'falha ao cobrar',
      stack,
    });
    expect(linhas[2]).toMatchObject({ msg: 'falha ao cobrar', stack });
    expect(linhas[2]).not.toHaveProperty('contexto');
  });

  it('warn e fatal descartam a stack, sem levá-la para msg', () => {
    const { linhas, nest } = capturarNest('MeuServico');
    const { stack } = new Error('Failed query: params: 52998224725');
    nest.warn('falhou', stack);
    nest.warn({ pedidoId: 'p1' }, stack);
    nest.fatal('falhou', stack);
    expect(linhas).toHaveLength(3);
    expect(JSON.stringify(linhas)).not.toContain('52998224725');
    expect(linhas[0]).toMatchObject({ contexto: 'MeuServico', msg: 'falhou' });
  });

  it('Error com texto: texto em msg, erro e stack em err', () => {
    const { linhas, nest } = capturarNest('MeuServico');
    const erro = new Error('falhou');
    nest.error(erro, 'falha ao cobrar');
    nest.error(erro);
    expect(linhas[0]).toMatchObject({
      contexto: 'MeuServico',
      msg: 'falha ao cobrar',
      err: { message: 'falhou', stack: erro.stack },
    });
    expect(linhas[1]).toMatchObject({ contexto: 'MeuServico', msg: 'falhou' });
  });

  it('erro de banco com a stack junto continua só com o resumo', () => {
    const { linhas, nest } = capturarNest('MeuServico');
    const erro = new Error('Failed query: insert ... params: 52998224725');
    nest.error(erro, erro.stack);
    expect(linhas[0]).toMatchObject({ contexto: 'MeuServico', msg: 'erro de banco' });
    expect(JSON.stringify(linhas[0])).not.toContain('52998224725');
  });
});
