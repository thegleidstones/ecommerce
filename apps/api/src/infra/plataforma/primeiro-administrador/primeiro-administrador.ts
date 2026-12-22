import { parseArgs } from 'node:util';
import { emailSchema, type LinkAcesso, nomePessoaSchema } from '@ecommerce/contratos';
import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { type AutorRegistro, registrarAuditoriaPlataforma } from '../../auditoria/auditoria.js';
import { usuariosEquipe } from '../../banco/schema/index.js';
import { executarTransacao } from '../../banco/transacao.js';
import { gerarLinkAcesso, reiniciarSegundoFator, travarPessoa } from '../acesso-equipe.js';
import type { TransacaoPlataforma } from '../banco-plataforma.service.js';

/** Motivo que pode ser mostrado: texto nosso, sem dado do driver nem da pessoa. */
export class ComandoRecusadoError extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = 'ComandoRecusadoError';
  }
}

export interface OpcoesComando {
  argumentos: string[];
  /** Papel "plataforma" (PLATAFORMA_DATABASE_URL). */
  urlPlataforma: string | undefined;
  /** A saída é um terminal? Fora dele, o link ficaria gravado em log. */
  terminal: boolean;
  escrever: (texto: string) => void;
}

const AUTOR: AutorRegistro = { atorTipo: 'sistema', atorId: null, requestId: null, ip: null };

/**
 * Cria o primeiro administrador do Master ou, com --recuperar, refaz o acesso de um que já existe, e
 * mostra o link para definir a senha. Confere tudo antes de gravar.
 */
export async function primeiroAdministrador(opcoes: OpcoesComando): Promise<void> {
  const { nome, email, urlMaster, recuperar } = lerArgumentos(opcoes.argumentos);
  if (!opcoes.urlPlataforma) throw new ComandoRecusadoError('Defina PLATAFORMA_DATABASE_URL.');
  if (!opcoes.terminal) {
    throw new ComandoRecusadoError(
      'Rode num terminal interativo (no Docker, com docker exec -it): o link de acesso não pode ir para um log.',
    );
  }

  const pool = new pg.Pool({ connectionString: opcoes.urlPlataforma, max: 1 });
  let link: LinkAcesso;
  try {
    link = await executarTransacao(pool, null, (tx) =>
      prepararAcesso(tx, { nome, email, recuperar }),
    );
  } finally {
    await pool.end();
  }

  opcoes.escrever(
    [
      recuperar ? 'Acesso refeito.' : 'Administrador criado.',
      'Abra o link para definir a senha. Ele vale por 24 horas, uma única vez, e não aparece de novo:',
      '',
      `${urlMaster}/definir-senha#token=${link.token}`,
      '',
    ].join('\n'),
  );
}

/** Tudo o que o comando grava, numa transação. */
export async function prepararAcesso(
  tx: TransacaoPlataforma,
  { nome, email, recuperar }: { nome?: string; email: string; recuperar: boolean },
): Promise<LinkAcesso> {
  // Duas execuções ao mesmo tempo: a segunda espera e já encontra o administrador da primeira.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('equipe:primeiro-administrador', 0))`,
  );
  const id = recuperar ? await recuperarAcesso(tx, email) : await criar(tx, nome!, email);
  return gerarLinkAcesso(tx, AUTOR, id);
}

async function criar(tx: TransacaoPlataforma, nome: string, email: string): Promise<string> {
  const [ativo] = await tx
    .select({ id: usuariosEquipe.id })
    .from(usuariosEquipe)
    .where(and(eq(usuariosEquipe.papel, 'administrador'), eq(usuariosEquipe.ativo, true)))
    .limit(1);
  if (ativo) {
    throw new ComandoRecusadoError(
      'Já existe um administrador ativo. Crie as outras pessoas pelo Master ou, se ele perdeu o acesso, use --recuperar com o e-mail dele.',
    );
  }
  const [criado] = await tx
    .insert(usuariosEquipe)
    .values({ nome, email, papel: 'administrador' })
    .onConflictDoNothing()
    .returning({ id: usuariosEquipe.id });
  if (!criado) {
    throw new ComandoRecusadoError(
      'Este e-mail já é de alguém da equipe. Se for um administrador desativado, use --recuperar.',
    );
  }
  await registrarAuditoriaPlataforma(tx, AUTOR, {
    acao: 'equipe.criada',
    alvo: `equipe:${criado.id}`,
    dados: { papel: 'administrador' },
  });
  return criado.id;
}

async function recuperarAcesso(tx: TransacaoPlataforma, email: string): Promise<string> {
  const [encontrado] = await tx
    .select({ id: usuariosEquipe.id })
    .from(usuariosEquipe)
    .where(eq(usuariosEquipe.email, email));
  const pessoa = encontrado && (await travarPessoa(tx, encontrado.id));
  if (pessoa?.papel !== 'administrador') {
    throw new ComandoRecusadoError('Nenhum administrador com este e-mail.');
  }
  if (!pessoa.ativo) {
    await tx.update(usuariosEquipe).set({ ativo: true }).where(eq(usuariosEquipe.id, pessoa.id));
    await registrarAuditoriaPlataforma(tx, AUTOR, {
      acao: 'equipe.reativada',
      alvo: `equipe:${pessoa.id}`,
    });
  }
  await reiniciarSegundoFator(tx, AUTOR, pessoa.id);
  return pessoa.id;
}

function lerArgumentos(argumentos: string[]) {
  const valores = separar(argumentos);
  const email = emailSchema.safeParse(valores.email);
  if (!email.success) throw new ComandoRecusadoError('Informe um --email válido.');
  const nome = nomePessoaSchema.safeParse(valores.nome);
  if (!valores.recuperar && !nome.success) {
    throw new ComandoRecusadoError('Informe o --nome da pessoa (de 2 a 120 caracteres).');
  }
  return {
    nome: nome.data,
    email: email.data,
    urlMaster: origemDoMaster(valores['url-master']),
    recuperar: valores.recuperar,
  };
}

function separar(argumentos: string[]) {
  try {
    return parseArgs({
      args: argumentos,
      options: {
        nome: { type: 'string' },
        email: { type: 'string' },
        'url-master': { type: 'string' },
        recuperar: { type: 'boolean', default: false },
      },
    }).values;
  } catch {
    throw new ComandoRecusadoError(
      'Uso: --nome "Nome" --email pessoa@exemplo.com --url-master https://master.exemplo.com [--recuperar]',
    );
  }
}

/** Só a origem. Sem https, o token passaria aberto pela rede: vale só na própria máquina. */
function origemDoMaster(valor: string | undefined): string {
  const url = valor && URL.canParse(valor) ? new URL(valor) : null;
  const local = url?.hostname === 'localhost' || url?.hostname.endsWith('.localhost');
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && local))) {
    throw new ComandoRecusadoError('Informe a --url-master com https (http só em localhost).');
  }
  return url.origin;
}
