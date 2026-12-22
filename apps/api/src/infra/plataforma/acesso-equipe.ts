import { randomBytes } from 'node:crypto';
import { type LinkAcesso, papelEquipeSchema, type PapelEquipe } from '@ecommerce/contratos';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { type AutorRegistro, registrarAuditoriaPlataforma } from '../auditoria/auditoria.js';
import { hashDoToken } from '../auth/token-link.js';
import {
  codigosRecuperacaoEquipe,
  credenciaisEquipe,
  linksAcessoEquipe,
  usuariosEquipe,
} from '../banco/schema/index.js';
import type { TransacaoPlataforma } from './banco-plataforma.service.js';

/*
 * Link de acesso e segundo fator da equipe, usados pela API (módulos master-*) e pelo comando do
 * primeiro administrador. Ordem das travas em toda transação: pessoa, link, credencial, códigos.
 */

const VALIDADE_LINK_MS = 24 * 3600_000;

/** O papel da pessoa, ou null se ela estiver inativa ou sem o acesso em dia. */
export async function papelAtivo(
  tx: TransacaoPlataforma,
  usuarioId: string,
): Promise<PapelEquipe | null> {
  const [usuario] = await tx
    .select({
      papel: usuariosEquipe.papel,
      ativo: usuariosEquipe.ativo,
      totpAtivadoEm: credenciaisEquipe.totpAtivadoEm,
      cadastroLiberado: credenciaisEquipe.cadastro2faLiberado,
      bloqueadoEm: credenciaisEquipe.segundoFatorBloqueadoEm,
    })
    .from(usuariosEquipe)
    .innerJoin(credenciaisEquipe, eq(credenciaisEquipe.usuarioId, usuariosEquipe.id))
    .where(eq(usuariosEquipe.id, usuarioId));
  // Bloqueada ou com o segundo fator refeito, a pessoa depende de um link novo: a sessão antiga não
  // vale, mesmo que ainda esteja no Redis (o comando do primeiro administrador não o acessa).
  const precisaDeLink =
    usuario?.bloqueadoEm || (!usuario?.totpAtivadoEm && !usuario?.cadastroLiberado);
  return usuario?.ativo && !precisaDeLink ? papelEquipeSchema.parse(usuario.papel) : null;
}

/** Condição do link que ainda não foi usado nem revogado (pode estar vencido). */
export const linkAberto = and(
  isNull(linksAcessoEquipe.usadoEm),
  isNull(linksAcessoEquipe.revogadoEm),
);

/**
 * Trava a pessoa até o fim da transação. NO KEY UPDATE disputa com outras mudanças da pessoa, mas
 * não com a chave estrangeira de quem só grava uma linha dela (códigos, links).
 */
export async function travarPessoa(tx: TransacaoPlataforma, usuarioId: string) {
  const [pessoa] = await tx
    .select()
    .from(usuariosEquipe)
    .where(eq(usuariosEquipe.id, usuarioId))
    .for('no key update');
  return pessoa ?? null;
}

export async function revogarLinksAbertos(
  tx: TransacaoPlataforma,
  usuarioId: string,
): Promise<void> {
  await tx
    .update(linksAcessoEquipe)
    .set({ revogadoEm: sql`now()` })
    .where(and(eq(linksAcessoEquipe.usuarioId, usuarioId), linkAberto));
}

/** Link novo, de uso único; revoga o aberto. O token só existe no retorno: o banco guarda o hash. */
export async function gerarLinkAcesso(
  tx: TransacaoPlataforma,
  autor: AutorRegistro,
  usuarioId: string,
): Promise<LinkAcesso> {
  await revogarLinksAbertos(tx, usuarioId);
  const token = randomBytes(32).toString('base64url');
  const expiraEm = new Date(Date.now() + VALIDADE_LINK_MS);
  await tx.insert(linksAcessoEquipe).values({
    usuarioId,
    tokenHash: hashDoToken(token),
    expiraEm,
    criadoPor: autor.atorId,
  });
  await registrarAuditoriaPlataforma(tx, autor, {
    acao: 'equipe.link_gerado',
    alvo: `equipe:${usuarioId}`,
  });
  return { token, expiraEm: expiraEm.toISOString() };
}

/**
 * Apaga o aplicativo e os códigos de recuperação e fecha o cadastro: quem tiver só a senha não
 * cadastra o próprio aplicativo. O cadastro reabre quando a pessoa usa um link.
 */
export async function reiniciarSegundoFator(
  tx: TransacaoPlataforma,
  autor: AutorRegistro,
  usuarioId: string,
): Promise<void> {
  await tx
    .update(credenciaisEquipe)
    .set({
      totpCifrado: null,
      totpAtivadoEm: null,
      totpUltimoPasso: null,
      cadastro2faLiberado: false,
    })
    .where(eq(credenciaisEquipe.usuarioId, usuarioId));
  await tx
    .delete(codigosRecuperacaoEquipe)
    .where(eq(codigosRecuperacaoEquipe.usuarioId, usuarioId));
  await registrarAuditoriaPlataforma(tx, autor, {
    acao: 'equipe.2fa_reiniciado',
    alvo: `equipe:${usuarioId}`,
  });
}

/**
 * Usa o link: grava a senha, tira o bloqueio e libera o cadastro do segundo fator só se não houver
 * um ativo. Devolve a pessoa, ou null se o link não vale (usado, vencido, revogado ou de inativo).
 */
export async function usarLinkAcesso(
  tx: TransacaoPlataforma,
  tokenHash: string,
  hashSenha: string,
  origem: Pick<AutorRegistro, 'requestId' | 'ip'>,
): Promise<{ id: string; email: string } | null> {
  const [link] = await tx
    .select({ usuarioId: linksAcessoEquipe.usuarioId })
    .from(linksAcessoEquipe)
    .where(eq(linksAcessoEquipe.tokenHash, tokenHash));
  if (!link) return null;
  const pessoa = await travarPessoa(tx, link.usuarioId);
  if (!pessoa?.ativo) return null;
  const [usado] = await tx
    .update(linksAcessoEquipe)
    .set({ usadoEm: sql`now()` })
    .where(
      and(
        eq(linksAcessoEquipe.tokenHash, tokenHash),
        linkAberto,
        gt(linksAcessoEquipe.expiraEm, sql`now()`),
      ),
    )
    .returning({ id: linksAcessoEquipe.id });
  if (!usado) return null;

  await tx
    .insert(credenciaisEquipe)
    .values({ usuarioId: pessoa.id, hashSenha, cadastro2faLiberado: true })
    .onConflictDoUpdate({
      target: credenciaisEquipe.usuarioId,
      set: {
        hashSenha,
        segundoFatorBloqueadoEm: null,
        cadastro2faLiberado: sql`${credenciaisEquipe.totpAtivadoEm} is null`,
      },
    });
  await registrarAuditoriaPlataforma(
    tx,
    { atorTipo: 'equipe', atorId: pessoa.id, ...origem },
    { acao: 'equipe.link_usado', alvo: `equipe:${pessoa.id}` },
  );
  return { id: pessoa.id, email: pessoa.email };
}
