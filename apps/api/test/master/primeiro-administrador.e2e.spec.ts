import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { hashDoToken } from '../../src/infra/auth/token-link.js';
import * as schema from '../../src/infra/banco/schema/index.js';
import {
  type OpcoesComando,
  prepararAcesso,
  primeiroAdministrador,
} from '../../src/infra/plataforma/primeiro-administrador/primeiro-administrador.js';
import { naLoja } from '../apoio/banco.js';

// Comando do primeiro administrador (etapa 7, fatia 3a). O banco dos testes já tem administradores:
// a criação roda numa transação que os desativa e é desfeita no fim.
let pool: pg.Pool;

beforeAll(() => {
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
});
afterAll(() => pool?.end());

const emailNovo = () => `adm-${randomUUID().slice(0, 8)}@plataforma.exemplo`;

const consultar = <T extends pg.QueryResultRow>(sql: string, parametros: unknown[]) =>
  naLoja(pool, null, async (c) => (await c.query<T>(sql, parametros)).rows);

async function rodar(argumentos: string[], opcoes: Partial<OpcoesComando> = {}): Promise<string> {
  let saida = '';
  await primeiroAdministrador({
    argumentos: ['--url-master', 'https://master.exemplo.com', ...argumentos],
    urlPlataforma: inject('bancoE2E').urlPlataforma,
    terminal: true,
    escrever: (texto) => (saida += texto),
    ...opcoes,
  });
  return saida;
}

describe('primeiro administrador', () => {
  it('cria uma vez, sem administrador ativo, e recusa a segunda', async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query('begin');
      await cliente.query(`update usuarios_equipe set ativo = false where papel = 'administrador'`);
      const tx = drizzle({ client: cliente, schema });
      const email = emailNovo();
      const link = await prepararAcesso(tx, { nome: 'Primeira', email, recuperar: false });
      const { rows } = await cliente.query(
        `select u.papel, u.ativo, l.criado_por from usuarios_equipe u
           join links_acesso_equipe l on l.usuario_id = u.id
          where u.email = $1 and l.token_hash = $2`,
        [email, hashDoToken(link.token)],
      );
      expect(rows).toEqual([{ papel: 'administrador', ativo: true, criado_por: null }]);
      await expect(
        prepararAcesso(tx, { nome: 'Segunda', email: emailNovo(), recuperar: false }),
      ).rejects.toThrow('Já existe um administrador ativo.');
    } finally {
      await cliente.query('rollback');
      cliente.release();
    }
  });

  it('com administrador ativo, recusa e não grava', async () => {
    const email = emailNovo();
    await expect(rodar(['--nome', 'Outra', '--email', email])).rejects.toThrow(
      'Já existe um administrador ativo.',
    );
    expect(await consultar('select 1 from usuarios_equipe where email = $1', [email])).toEqual([]);
  });

  it('--recuperar reativa, apaga o segundo fator e mostra o link', async () => {
    const id = randomUUID();
    const email = emailNovo();
    await consultar(
      `insert into usuarios_equipe (id, nome, email, papel, ativo)
       values ($1, 'Perdeu o Acesso', $2, 'administrador', false)`,
      [id, email],
    );
    await consultar(
      `insert into credenciais_equipe (usuario_id, hash_senha, totp_cifrado, totp_ativado_em)
       values ($1, 'x', 'x', now())`,
      [id],
    );
    const saida = await rodar(['--recuperar', '--email', email.toUpperCase()]);
    const token = /https:\/\/master\.exemplo\.com\/definir-senha#token=([\w-]{43})\n/.exec(saida);
    const [linha] = await consultar(
      `select u.ativo, c.totp_cifrado, c.totp_ativado_em, c.cadastro_2fa_liberado, l.token_hash
         from usuarios_equipe u join credenciais_equipe c on c.usuario_id = u.id
         join links_acesso_equipe l on l.usuario_id = u.id where u.id = $1`,
      [id],
    );
    expect(linha).toEqual({
      ativo: true,
      totp_cifrado: null,
      totp_ativado_em: null,
      cadastro_2fa_liberado: false,
      token_hash: hashDoToken(token![1]!),
    });
    const auditoria = await consultar<{ acao: string; ator_tipo: string }>(
      'select acao, ator_tipo from auditoria_plataforma where alvo = $1',
      [`equipe:${id}`],
    );
    expect(auditoria.map((r) => r.acao).sort()).toEqual([
      'equipe.2fa_reiniciado',
      'equipe.link_gerado',
      'equipe.reativada',
    ]);
    expect(new Set(auditoria.map((r) => r.ator_tipo))).toEqual(new Set(['sistema']));

    // Sem terminal: recusa antes de gravar, e o link de cima continua o aberto.
    await expect(rodar(['--recuperar', '--email', email], { terminal: false })).rejects.toThrow(
      'terminal interativo',
    );
    const links = await consultar(
      'select revogado_em from links_acesso_equipe where usuario_id = $1',
      [id],
    );
    expect(links).toEqual([{ revogado_em: null }]);
  });

  it('--recuperar só vale para administrador', async () => {
    for (const email of [emailNovo(), 'leo@plataforma.exemplo']) {
      await expect(rodar(['--recuperar', '--email', email])).rejects.toThrow(
        'Nenhum administrador com este e-mail.',
      );
    }
  });

  it.each([
    [['--nome', 'Ana', '--email', 'nada'], '--email'],
    [['--email', 'ana@exemplo.com'], '--nome'],
    [
      ['--nome', 'Ana', '--email', 'ana@exemplo.com', '--url-master', 'http://x.com'],
      '--url-master',
    ],
    [['--desconhecida'], 'Uso:'],
  ])('argumentos inválidos: %j', async (argumentos, mensagem) => {
    await expect(rodar(argumentos)).rejects.toThrow(mensagem);
  });
});
