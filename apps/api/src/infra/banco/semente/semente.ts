import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { gerarHashSenha } from '../../auth/senhas.js';
import {
  auditoriaLoja,
  convitesLojista,
  credenciaisEquipe,
  credenciaisLojista,
  membrosLoja,
  tenants,
  usuariosEquipe,
  usuariosLojista,
} from '../schema/index.js';
import { executarTransacao } from '../transacao.js';
import { semearCatalogo } from './catalogo.js';
import { SEMENTE } from './dados.js';
import { semearIntegracoes } from './integracoes.js';
import { semearTemas } from './tema.js';

/** Hosts onde a semente pode rodar: compose local, rede do compose e Testcontainers. */
export const HOSTS_PERMITIDOS = ['localhost', '127.0.0.1', '::1', '[::1]', 'postgres'];

export class SementeRecusadaError extends Error {
  constructor(motivo: string) {
    super(`Semente recusada: ${motivo}`);
    this.name = 'SementeRecusadaError';
  }
}

export interface OpcoesSemente {
  /** Papel "app" (grava pela loja, com RLS). */
  urlApp: string;
  /** Papel "plataforma" (lojas, equipe e usuários). */
  urlPlataforma: string;
  /** Papel "login_lojista" (senhas dos lojistas, pelo mesmo fluxo do convite). */
  urlLogin: string;
  ambiente: string | undefined;
  hostsExtras?: string[];
}

function conferirDestino(opcoes: OpcoesSemente): void {
  if (opcoes.ambiente === 'production') throw new SementeRecusadaError('NODE_ENV=production.');
  const permitidos = [...HOSTS_PERMITIDOS, ...(opcoes.hostsExtras ?? [])];
  for (const url of [opcoes.urlApp, opcoes.urlPlataforma, opcoes.urlLogin]) {
    const host = new URL(url).hostname;
    if (!permitidos.includes(host)) {
      throw new SementeRecusadaError('o banco não é o do compose local nem o dos testes.');
    }
  }
}

/**
 * Grava os dados de exemplo pelos papéis reais (nunca como superusuário), para exercitar o RLS.
 * Idempotente: rodar de novo não duplica nada.
 */
export async function semear(opcoes: OpcoesSemente): Promise<void> {
  conferirDestino(opcoes);
  const poolPlataforma = new pg.Pool({ connectionString: opcoes.urlPlataforma, max: 2 });
  const poolApp = new pg.Pool({ connectionString: opcoes.urlApp, max: 2 });
  const poolLogin = new pg.Pool({ connectionString: opcoes.urlLogin, max: 1 });
  try {
    const hashSenha = await gerarHashSenha(SEMENTE.senha);
    await executarTransacao(poolPlataforma, null, async (tx) => {
      await tx
        .insert(tenants)
        .values(
          Object.values(SEMENTE.lojas).map((loja) => ({
            ...loja,
            status: 'ativa' as const,
            ativadaEm: new Date(),
          })),
        )
        .onConflictDoNothing();
      await tx
        .insert(usuariosEquipe)
        .values(Object.values(SEMENTE.equipe).map((usuario) => ({ ...usuario })))
        .onConflictDoNothing();
      await tx
        .insert(usuariosLojista)
        .values(Object.values(SEMENTE.lojistas).map(({ id, nome, email }) => ({ id, nome, email })))
        .onConflictDoNothing();
      // Equipe: senha e cadastro do segundo fator liberado (o TOTP é cadastrado no primeiro login).
      await tx
        .insert(credenciaisEquipe)
        .values(
          Object.values(SEMENTE.equipe).map(({ id }) => ({
            usuarioId: id,
            hashSenha,
            cadastro2faLiberado: true,
          })),
        )
        .onConflictDoNothing();
    });

    for (const [chave, loja] of Object.entries(SEMENTE.lojas)) {
      const membros = Object.values(SEMENTE.lojistas).filter((usuario) => usuario.loja === chave);
      await executarTransacao(poolPlataforma, loja.id, async (tx) => {
        await tx
          .insert(membrosLoja)
          .values(membros.map((m) => ({ tenantId: loja.id, usuarioId: m.id, papel: m.papel })))
          .onConflictDoNothing();
      });

      // Histórico pelo papel "app", como faria a API no contexto da loja.
      const dono = membros.find((m) => m.papel === 'dono')!;
      await executarTransacao(poolApp, loja.id, async (tx) => {
        const existentes = await tx.select({ id: auditoriaLoja.id }).from(auditoriaLoja).limit(1);
        if (existentes.length > 0) return;
        await tx.insert(auditoriaLoja).values([
          { tenantId: loja.id, atorTipo: 'sistema', acao: 'loja.semente', alvo: `loja:${loja.id}` },
          {
            tenantId: loja.id,
            atorTipo: 'lojista',
            atorId: dono.id,
            acao: 'loja.configurada',
            alvo: `loja:${loja.id}`,
            dados: { campos: ['nome'] },
          },
        ]);
      });
    }

    // Lojistas: a senha entra pelo mesmo caminho do convite (plataforma cria, login_lojista consome).
    for (const lojista of Object.values(SEMENTE.lojistas)) {
      const loja = SEMENTE.lojas[lojista.loja];
      const tokenHash = createHash('sha256').update(randomBytes(32)).digest('hex');
      const criou = await executarTransacao(poolPlataforma, loja.id, async (tx) => {
        const comSenha = await tx
          .select({ usuarioId: credenciaisLojista.usuarioId })
          .from(credenciaisLojista)
          .where(eq(credenciaisLojista.usuarioId, lojista.id));
        if (comSenha.length > 0) return false;
        await tx
          .update(convitesLojista)
          .set({ revogadoEm: new Date() })
          .where(eq(convitesLojista.usuarioId, lojista.id));
        await tx.insert(convitesLojista).values({
          tenantId: loja.id,
          usuarioId: lojista.id,
          tokenHash,
          expiraEm: new Date(Date.now() + 60_000),
        });
        return true;
      });
      if (criou) {
        await poolLogin.query('select definir_senha_por_convite($1, $2, null, null)', [
          tokenHash,
          hashSenha,
        ]);
      }
    }

    await semearCatalogo(poolApp);
    await semearTemas(poolApp);
    await semearIntegracoes(poolApp);
  } finally {
    await Promise.all([poolPlataforma.end(), poolApp.end(), poolLogin.end()]);
  }
}
