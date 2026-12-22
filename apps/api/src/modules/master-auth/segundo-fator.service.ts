import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { registrarAuditoriaPlataforma } from '../../infra/auditoria/auditoria.js';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../infra/auth/cofre-segredos.js';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { SessoesService } from '../../infra/auth/sessoes.service.js';
import {
  gerarCodigosRecuperacao,
  hashCodigoRecuperacao,
  passoDoCodigo,
} from '../../infra/auth/totp.js';
import { codigosRecuperacaoEquipe, credenciaisEquipe } from '../../infra/banco/schema/index.js';
import {
  BancoPlataforma,
  type TransacaoPlataforma,
} from '../../infra/plataforma/banco-plataforma.service.js';

export interface Origem {
  requestId: string | null;
  ip: string | null;
}

/** 400 no campo, nunca 401: no Master, 401 leva à tela de entrada. */
const codigoRecusado = () =>
  new BadRequestException({
    mensagem: 'Dados inválidos.',
    problemas: [{ campo: 'codigo', mensagem: 'Código incorreto.' }],
  });

/**
 * Conferência do segundo fator da equipe, no login e nas confirmações de quem já entrou. Conta os
 * códigos errados e bloqueia a conta no teto do dia (decisão 0011); só o uso de um link desbloqueia.
 */
@Injectable()
export class SegundoFatorService {
  constructor(
    private readonly banco: BancoPlataforma,
    private readonly sessoes: SessoesService,
    private readonly limites: LimitesService,
    @Inject(COFRE_SEGREDOS) private readonly cofre: CofreSegredos,
  ) {}

  /**
   * Confirmação de uma ação por quem já entrou: só o código do aplicativo (nunca o de recuperação),
   * com os limites do login. Lança 400 no campo `codigo` ou 429.
   */
  async confirmar(usuarioId: string, codigo: string, origem: Origem): Promise<void> {
    await this.limites.tentativaSegundoFator(usuarioId);
    if (await this.conferirTotp(usuarioId, codigo)) return;
    await this.registrarErro(usuarioId, origem);
    throw codigoRecusado();
  }

  /**
   * Aceita só um passo maior que o último usado (UPDATE condicional): o mesmo código não vale duas
   * vezes. Conta bloqueada não passa, nem com o código certo.
   */
  async conferirTotp(usuarioId: string, codigo: string): Promise<boolean> {
    const [credencial] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({ totpCifrado: credenciaisEquipe.totpCifrado })
        .from(credenciaisEquipe)
        .where(eq(credenciaisEquipe.usuarioId, usuarioId)),
    );
    if (!credencial?.totpCifrado) return false;
    const passo = passoDoCodigo(
      this.cofre.decifrar(credencial.totpCifrado, `totp:${usuarioId}`),
      codigo,
    );
    if (passo === null) return false;
    const atualizadas = await this.banco.transacaoGlobal((tx) =>
      tx
        .update(credenciaisEquipe)
        .set({ totpUltimoPasso: passo })
        .where(
          and(
            eq(credenciaisEquipe.usuarioId, usuarioId),
            // O segundo fator pode ter sido refeito depois da leitura.
            eq(credenciaisEquipe.totpCifrado, credencial.totpCifrado!),
            isNull(credenciaisEquipe.segundoFatorBloqueadoEm),
            or(
              isNull(credenciaisEquipe.totpUltimoPasso),
              lt(credenciaisEquipe.totpUltimoPasso, passo),
            ),
          ),
        )
        .returning({ usuarioId: credenciaisEquipe.usuarioId }),
    );
    return atualizadas.length === 1;
  }

  async usarCodigoRecuperacao(usuarioId: string, codigo: string): Promise<boolean> {
    const hash = hashCodigoRecuperacao(this.limites.hmacRecuperacao, codigo);
    return this.banco.transacaoGlobal(async (tx) => {
      if (!(await this.travarAtivo(tx, usuarioId))) return false;
      const usados = await tx
        .update(codigosRecuperacaoEquipe)
        .set({ usadoEm: sql`now()` })
        .where(
          and(
            eq(codigosRecuperacaoEquipe.usuarioId, usuarioId),
            eq(codigosRecuperacaoEquipe.hash, hash),
            isNull(codigosRecuperacaoEquipe.usadoEm),
          ),
        )
        .returning({ id: codigosRecuperacaoEquipe.id });
      return usados.length === 1;
    });
  }

  /** Código recusado: audita, conta no dia e, no teto, bloqueia a conta e derruba as sessões. */
  async registrarErro(usuarioId: string, origem: Origem): Promise<void> {
    const autor = { atorTipo: 'equipe' as const, atorId: usuarioId, ...origem };
    const bloquear = await this.limites.erroSegundoFator(usuarioId);
    await this.banco.transacaoGlobal(async (tx) => {
      await registrarAuditoriaPlataforma(tx, autor, {
        acao: 'auth.falhou',
        dados: { motivo: 'codigo_incorreto' },
      });
      if (!bloquear) return;
      const bloqueadas = await tx
        .update(credenciaisEquipe)
        .set({ segundoFatorBloqueadoEm: sql`now()` })
        .where(
          and(
            eq(credenciaisEquipe.usuarioId, usuarioId),
            isNull(credenciaisEquipe.segundoFatorBloqueadoEm),
          ),
        )
        .returning({ usuarioId: credenciaisEquipe.usuarioId });
      if (bloqueadas.length > 0) {
        await registrarAuditoriaPlataforma(tx, autor, { acao: 'auth.2fa_bloqueado' });
      }
    });
    if (bloquear) await this.sessoes.revogarTodas('equipe', usuarioId);
  }

  /** Códigos novos, no lugar de todos os anteriores, para quem confirmou com o aplicativo. */
  async trocarCodigosRecuperacao(
    usuarioId: string,
    codigo: string,
    origem: Origem,
  ): Promise<string[]> {
    await this.confirmar(usuarioId, codigo, origem);
    return this.banco.transacaoGlobal(async (tx) => {
      // O segundo fator pode ter sido refeito, ou a conta bloqueada, logo depois da conferência.
      if (!(await this.travarAtivo(tx, usuarioId))) throw codigoRecusado();
      const codigos = await this.gravarCodigosRecuperacao(tx, usuarioId);
      await registrarAuditoriaPlataforma(
        tx,
        { atorTipo: 'equipe', atorId: usuarioId, ...origem },
        { acao: 'auth.codigos_recuperacao_gerados' },
      );
      return codigos;
    });
  }

  /** Gera e grava os códigos de recuperação. Invalida todos os anteriores. */
  async gravarCodigosRecuperacao(tx: TransacaoPlataforma, usuarioId: string): Promise<string[]> {
    const codigos = gerarCodigosRecuperacao();
    await tx
      .delete(codigosRecuperacaoEquipe)
      .where(eq(codigosRecuperacaoEquipe.usuarioId, usuarioId));
    await tx.insert(codigosRecuperacaoEquipe).values(
      codigos.map((codigo) => ({
        usuarioId,
        hash: hashCodigoRecuperacao(this.limites.hmacRecuperacao, codigo),
      })),
    );
    return codigos;
  }

  /** Trava a credencial e diz se o segundo fator está ativo e sem bloqueio. */
  private async travarAtivo(tx: TransacaoPlataforma, usuarioId: string): Promise<boolean> {
    const [credencial] = await tx
      .select({
        ativadoEm: credenciaisEquipe.totpAtivadoEm,
        bloqueadoEm: credenciaisEquipe.segundoFatorBloqueadoEm,
      })
      .from(credenciaisEquipe)
      .where(eq(credenciaisEquipe.usuarioId, usuarioId))
      .for('no key update');
    return Boolean(credencial?.ativadoEm && !credencial.bloqueadoEm);
  }
}
