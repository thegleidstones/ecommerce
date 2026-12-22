import type { LoggerService } from '@nestjs/common';
import type { Servico } from '@ecommerce/contratos';
import { pino, type DestinationStream, type Logger } from 'pino';
import type { Configuracao } from '../../config/configuracao.js';
import { armazenamentoContexto } from '../contexto/contexto.js';
import { resumoDoErro } from '../erros/filtro-excecoes.js';

const CAMPOS_CLIENTE = [
  'cpf',
  'telefone',
  'cliente',
  'endereco',
  'clienteCpf',
  'clienteEmail',
  'clienteNome',
  'clienteTelefone',
  'enderecoEntrega',
  // Dados de envio da loja (fatia 8a): documento e endereço do lojista.
  'remetente',
  'remetenteNome',
  'remetenteDocumento',
  'remetenteTelefone',
  'remetenteEmail',
  'inscricaoEstadual',
  // Token do desafio anti-robô (vale uma vez, mas nunca vai para o log).
  'verificacaoHumana',
  // Etiqueta (fatia 8d): chave da NF-e do pedido, destinatário e conteúdo do volume.
  'nfeChave',
  'nfe_chave',
  'chave',
  'destinatario',
  'produtos',
  // E-mail ao comprador (etapa 6): destinatário e corpo da mensagem.
  'para',
  'html',
  'texto',
  // Contato da loja (fatia 2b): pode ser um endereço pessoal.
  'contato',
  'responderPara',
  'reply_to',
  'emailContato',
];

/** Credenciais das integrações das lojas (decisão 0008), decifradas ou não. */
const CAMPOS_CREDENCIAIS = [
  'credenciais',
  'credenciaisCifradas',
  'credenciais_cifradas',
  // Asaas (fatia 3b): chave de API do lojista e token do webhook (3c).
  'chaveApi',
  'tokenWebhook',
  'access_token',
  // Melhor Envio (fatia 8a): tokens da loja, código e state da autorização e segredo do aplicativo.
  'accessToken',
  'refreshToken',
  'refresh_token',
  'clientSecret',
  'client_secret',
  'code',
  'state',
  'MELHOR_ENVIO_CLIENT_SECRET_SANDBOX',
  'MELHOR_ENVIO_CLIENT_SECRET_PRODUCAO',
];

/** Dentro destes, `code` é o código do erro (ECONNREFUSED, 23505), que o log precisa mostrar. */
const CAMPOS_ERRO = new Set(['err', 'erro', 'error', 'cause']);

function censurar(valor: unknown, caminho: string[]): unknown {
  // A consulta pode trazer dado pessoal (a busca de lojas do Master aceita CPF): fica só o caminho.
  if (caminho.at(-1) === 'url' && caminho.at(-2) === 'req') {
    return typeof valor === 'string' ? valor.split('?')[0] : valor;
  }
  const doErro = caminho.at(-1) === 'code' && CAMPOS_ERRO.has(caminho.at(-2) ?? '');
  return doErro ? valor : '[oculto]';
}

/** Logs em JSON na saída padrão, com campos sensíveis ocultos. */
export function criarLogger(
  configuracao: Pick<Configuracao, 'LOG_LEVEL' | 'APP_VERSION'>,
  servico: Servico,
  destino?: DestinationStream,
): Logger {
  const opcoes: pino.LoggerOptions = {
    level: configuracao.LOG_LEVEL,
    base: { servico, versao: configuracao.APP_VERSION },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Loja e requisição do contexto em todo log emitido dentro dele.
    mixin() {
      const contexto = armazenamentoContexto.getStore();
      return contexto
        ? { request_id: contexto.requestId, tenant_id: contexto.tenantId ?? undefined }
        : {};
    },
    redact: {
      paths: [
        'req.url',
        'req.headers.authorization',
        'req.headers.cookie',
        // Vitrine: token do carrinho (vale como credencial), IP do comprador e assinatura.
        'req.headers["x-vitrine-carrinho"]',
        'req.headers["x-vitrine-ip"]',
        'req.headers["x-vitrine-assinatura"]',
        'req.headers["idempotency-key"]',
        // Token do webhook do Asaas (fatia 3c), já oculto desde a 3b.
        'req.headers["asaas-access-token"]',
        'res.headers["set-cookie"]',
        ...['senha', 'senhaAtual', 'senhaNova', 'hashSenha', 'hash_senha'].flatMap((campo) => [
          campo,
          `*.${campo}`,
          `*.*.${campo}`,
        ]),
        '*.password',
        '*.token',
        '*.segredo',
        'email',
        '*.email',
        'documento',
        '*.documento',
        // Cliente do pedido (LGPD): na raiz e até dois níveis de objeto.
        ...CAMPOS_CLIENTE.flatMap((campo) => [campo, `*.${campo}`, `*.*.${campo}`]),
        ...CAMPOS_CREDENCIAIS.flatMap((campo) => [campo, `*.${campo}`, `*.*.${campo}`]),
        // Com o nome literal, o censor recebe a chave de fora (no curinga ela não vem): ver censurar.
        ...[...CAMPOS_ERRO].map((campo) => `${campo}.code`),
        '*.DATABASE_URL',
        '*.PLATAFORMA_DATABASE_URL',
        '*.LOGIN_DATABASE_URL',
        '*.SISTEMA_DATABASE_URL',
        '*.MIGRATOR_DATABASE_URL',
        '*.REDIS_URL',
        '*.APP_DB_PASSWORD',
        '*.PLATAFORMA_DB_PASSWORD',
        '*.SISTEMA_DB_PASSWORD',
        '*.MIGRATOR_DB_PASSWORD',
        '*.ARMAZENAMENTO_CHAVE_ACESSO',
        '*.ARMAZENAMENTO_CHAVE_SECRETA',
        'TURNSTILE_CHAVE_SECRETA',
        '*.TURNSTILE_CHAVE_SECRETA',
        'RESEND_CHAVE_API',
        '*.RESEND_CHAVE_API',
        'RESEND_SEGREDO_WEBHOOK',
        '*.RESEND_SEGREDO_WEBHOOK',
        // Opções do adaptador e corpo do siteverify (chave secreta e token).
        ...['chaveSecreta', 'secret', 'response'].flatMap((campo) => [campo, `*.${campo}`]),
        // Cabeçalhos do envio de imagem. A URL assinada (campo `url`, nome genérico demais para
        // ocultar sem esconder `req.url`) nunca é registrada: não logar a resposta do envio.
        'cabecalhos',
        '*.cabecalhos',
      ],
      censor: censurar,
    },
  };
  return destino ? pino(opcoes, destino) : pino(opcoes);
}

type Nivel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

/**
 * Adapta o pino ao LoggerService do NestJS (mensagem ou objeto, [texto], [stack], [contexto]).
 * O texto vai para `msg`, que não passa pelo redact: só texto fixo, nunca `erro.message`.
 */
export class LoggerPino implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('info', mensagem, extras);
  }
  error(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('error', mensagem, extras);
  }
  warn(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('warn', mensagem, extras);
  }
  debug(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('debug', mensagem, extras);
  }
  verbose(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('trace', mensagem, extras);
  }
  fatal(mensagem: unknown, ...extras: unknown[]): void {
    this.escrever('fatal', mensagem, extras);
  }

  private escrever(nivel: Nivel, mensagem: unknown, extras: unknown[]): void {
    const { contexto, texto, stack } = separarExtras(nivel, mensagem, extras);
    const campos = { contexto, ...(stack ? { stack } : {}) };
    if (mensagem instanceof Error && erroDeBanco(mensagem)) {
      // Erro do Drizzle/pg: a mensagem (e a stack, que a repete) traz consulta e parâmetros; o
      // detail, valores. Só o resumo.
      this.logger[nivel]({ contexto, erro: resumoDoErro(mensagem) }, 'erro de banco');
    } else if (mensagem instanceof Error) {
      this.logger[nivel]({ ...campos, err: mensagem }, texto ?? mensagem.message);
    } else if (typeof mensagem === 'string') {
      this.logger[nivel](campos, texto ? `${mensagem}: ${texto}` : mensagem);
    } else {
      this.logger[nivel]({ ...campos, dados: mensagem }, texto);
    }
  }
}

/**
 * Separa o que vem depois da mensagem. O Logger do Nest acrescenta o próprio contexto por último;
 * sem contexto, o único extra de `warn({ ... }, 'texto do aviso')` é o texto. O contexto é um nome
 * de classe, sem espaços: é o que distingue os dois. A stack só é registrada em `error`; nos outros
 * níveis é descartada, para nunca ir parar em `msg`.
 */
function separarExtras(nivel: Nivel, mensagem: unknown, extras: unknown[]) {
  const textos = extras.filter((extra) => typeof extra === 'string');
  const posicao = textos.findIndex((texto) => /\n\s+at /.test(texto));
  const stack = posicao >= 0 ? textos.splice(posicao, 1)[0] : undefined;
  const soTexto = typeof mensagem !== 'string' && textos.length === 1 && /\s/.test(textos[0] ?? '');
  const contexto = soTexto ? undefined : textos.pop();
  return { contexto, texto: textos[0], stack: nivel === 'error' ? stack : undefined };
}

/** Erro vindo do banco (Drizzle embrulha o do pg em `cause`, com `code` SQLSTATE). */
function erroDeBanco(erro: Error): boolean {
  const causa = (erro as { cause?: unknown }).cause;
  const temCodigo = (e: unknown) =>
    typeof (e as { code?: unknown } | null)?.code === 'string' &&
    typeof (e as { severity?: unknown } | null)?.severity === 'string';
  return erro.message.startsWith('Failed query') || temCodigo(erro) || temCodigo(causa);
}
