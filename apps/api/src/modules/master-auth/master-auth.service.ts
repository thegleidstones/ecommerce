import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  type CadastroTotpResposta,
  codigoTotpSchema,
  type EntrarEntrada,
  type EtapaEntrada,
  PERMISSOES_POR_PAPEL_EQUIPE,
  papelEquipeSchema,
  type SessaoEquipeResposta,
} from '@ecommerce/contratos';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import {
  registrarAuditoriaPlataforma,
  type AutorRegistro,
} from '../../infra/auditoria/auditoria.js';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../infra/auth/cofre-segredos.js';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { conferirSenha } from '../../infra/auth/senhas.js';
import { SessoesService } from '../../infra/auth/sessoes.service.js';
import {
  gerarCodigosRecuperacao,
  hashCodigoRecuperacao,
  novoSegredoTotp,
  passoDoCodigo,
} from '../../infra/auth/totp.js';
import {
  codigosRecuperacaoEquipe,
  credenciaisEquipe,
  usuariosEquipe,
} from '../../infra/banco/schema/index.js';
import { resumoDoErro } from '../../infra/erros/filtro-excecoes.js';
import { BancoPlataforma } from '../../infra/plataforma/banco-plataforma.service.js';

const CREDENCIAIS_INVALIDAS = 'E-mail ou senha incorretos.';
const SESSAO_PENDENTE_EXPIRADA = 'A verificação expirou. Entre de novo.';

export interface Origem {
  requestId: string | null;
  ip: string | null;
}

export interface ResultadoEntrada {
  etapa: Exclude<EtapaEntrada, 'concluido'>;
  tokenPendente: string;
}

/**
 * Login da equipe: senha → segundo fator (TOTP ou código de recuperação) → sessão. A sessão de
 * equipe só nasce depois do segundo fator; antes disso existe só a sessão pendente (5 min,
 * no máximo 5 códigos). Tudo fica na auditoria da plataforma, só com identificadores.
 */
@Injectable()
export class MasterAuthService {
  private readonly logger = new Logger(MasterAuthService.name);

  constructor(
    private readonly banco: BancoPlataforma,
    private readonly sessoes: SessoesService,
    private readonly limites: LimitesService,
    @Inject(COFRE_SEGREDOS) private readonly cofre: CofreSegredos,
  ) {}

  private async auditar(
    usuarioId: string,
    origem: Origem,
    acao: string,
    dados: Record<string, string> = {},
  ): Promise<void> {
    const autor: AutorRegistro = { atorTipo: 'equipe', atorId: usuarioId, ...origem };
    await this.banco.transacaoGlobal((tx) =>
      registrarAuditoriaPlataforma(tx, autor, { acao, dados }),
    );
  }

  async entrar(entrada: EntrarEntrada, origem: Origem): Promise<ResultadoEntrada> {
    const liberar = await this.limites.antesDoLogin('equipe', entrada.email, origem.ip);
    try {
      return await this.conferirSenhaEquipe(entrada, origem);
    } finally {
      await liberar();
    }
  }

  private async conferirSenhaEquipe(
    entrada: EntrarEntrada,
    origem: Origem,
  ): Promise<ResultadoEntrada> {
    const [usuario] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({
          id: usuariosEquipe.id,
          ativo: usuariosEquipe.ativo,
          hashSenha: credenciaisEquipe.hashSenha,
          totpAtivadoEm: credenciaisEquipe.totpAtivadoEm,
          cadastroLiberado: credenciaisEquipe.cadastro2faLiberado,
        })
        .from(usuariosEquipe)
        .leftJoin(credenciaisEquipe, eq(credenciaisEquipe.usuarioId, usuariosEquipe.id))
        .where(eq(usuariosEquipe.email, entrada.email)),
    );

    const hash = usuario?.ativo ? (usuario.hashSenha ?? null) : null;
    const valida = await conferirSenha(hash, entrada.senha);
    if (!usuario || !valida) {
      await this.limites.falhaDeLogin('equipe', entrada.email);
      // Fora do caminho da resposta: o tempo não revela se o e-mail existe.
      if (usuario) {
        this.auditar(usuario.id, origem, 'auth.falhou', {
          motivo: usuario.ativo ? 'senha_incorreta' : 'usuario_inativo',
        }).catch((erro: unknown) => {
          this.logger.error(resumoDoErro(erro), 'falha ao auditar o login');
        });
      }
      throw new UnauthorizedException(CREDENCIAIS_INVALIDAS);
    }
    await this.limites.sucessoDeLogin('equipe', entrada.email);

    let etapa: ResultadoEntrada['etapa'];
    if (usuario.totpAtivadoEm) {
      etapa = 'segundo_fator';
    } else if (usuario.cadastroLiberado) {
      etapa = 'cadastrar_segundo_fator';
    } else {
      await this.auditar(usuario.id, origem, 'auth.falhou', {
        motivo: 'segundo_fator_nao_liberado',
      });
      throw new ForbiddenException(
        'Seu acesso precisa ser liberado por um administrador antes do primeiro login.',
      );
    }
    const tokenPendente = await this.sessoes.criarPre2fa({
      usuarioId: usuario.id,
      etapa,
      segredoPendente: null,
    });
    await this.auditar(usuario.id, origem, 'auth.senha_conferida');
    return { etapa, tokenPendente };
  }

  /** Confere o código (TOTP sem replay, ou código de recuperação de uso único) e abre a sessão. */
  async segundoFator(
    tokenPendente: string | undefined,
    codigo: string,
    origem: Origem,
  ): Promise<string> {
    const pendente = await this.sessoes.lerPre2fa(tokenPendente);
    if (!pendente || pendente.etapa !== 'segundo_fator') {
      throw new UnauthorizedException(SESSAO_PENDENTE_EXPIRADA);
    }
    await this.contarTentativa(tokenPendente!, pendente.usuarioId);

    const porTotp = codigoTotpSchema.safeParse(codigo).success;
    const valido = porTotp
      ? await this.conferirTotp(pendente.usuarioId, codigo)
      : await this.usarCodigoRecuperacao(pendente.usuarioId, codigo);
    if (!valido) {
      await this.auditar(pendente.usuarioId, origem, 'auth.falhou', { motivo: 'codigo_incorreto' });
      throw new UnauthorizedException('Código incorreto.');
    }
    return this.concluir(
      tokenPendente!,
      pendente.usuarioId,
      origem,
      porTotp ? 'totp' : 'recuperacao',
    );
  }

  /**
   * Primeiro cadastro do TOTP: só com a senha conferida e se um administrador liberou (a semente
   * libera os usuários de exemplo). Gera o segredo, guardado cifrado na sessão pendente até a
   * confirmação.
   */
  async iniciarCadastro(tokenPendente: string | undefined): Promise<CadastroTotpResposta> {
    const pendente = await this.sessoes.lerPre2fa(tokenPendente);
    if (!pendente || pendente.etapa !== 'cadastrar_segundo_fator') {
      throw new UnauthorizedException(SESSAO_PENDENTE_EXPIRADA);
    }
    const [usuario] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({ email: usuariosEquipe.email })
        .from(usuariosEquipe)
        .innerJoin(credenciaisEquipe, eq(credenciaisEquipe.usuarioId, usuariosEquipe.id))
        .where(
          and(
            eq(usuariosEquipe.id, pendente.usuarioId),
            eq(credenciaisEquipe.cadastro2faLiberado, true),
            isNull(credenciaisEquipe.totpAtivadoEm),
          ),
        ),
    );
    if (!usuario) throw new ForbiddenException('Cadastro do segundo fator não liberado.');
    const { segredo, uri } = novoSegredoTotp(usuario.email);
    const guardou = await this.sessoes.guardarSegredoPendente(
      tokenPendente!,
      this.cofre.cifrar(segredo, `totp-pendente:${pendente.usuarioId}`),
    );
    if (!guardou) throw new UnauthorizedException(SESSAO_PENDENTE_EXPIRADA);
    return { uriOtpauth: uri, segredo };
  }

  /** Confirma o cadastro com um código do aplicativo, gera os códigos de recuperação e abre a sessão. */
  async confirmarCadastro(
    tokenPendente: string | undefined,
    codigo: string,
    origem: Origem,
  ): Promise<{ codigos: string[]; tokenSessao: string }> {
    const pendente = await this.sessoes.lerPre2fa(tokenPendente);
    if (!pendente || pendente.etapa !== 'cadastrar_segundo_fator' || !pendente.segredoPendente) {
      throw new UnauthorizedException(SESSAO_PENDENTE_EXPIRADA);
    }
    const usuarioId = pendente.usuarioId;
    await this.contarTentativa(tokenPendente!, usuarioId);

    const segredo = this.cofre.decifrar(pendente.segredoPendente, `totp-pendente:${usuarioId}`);
    const passo = passoDoCodigo(segredo, codigo);
    if (passo === null) {
      await this.auditar(usuarioId, origem, 'auth.falhou', { motivo: 'codigo_incorreto' });
      throw new UnauthorizedException('Código incorreto.');
    }

    const codigos = gerarCodigosRecuperacao();
    const ativou = await this.banco.transacaoGlobal(async (tx) => {
      const atualizadas = await tx
        .update(credenciaisEquipe)
        .set({
          totpCifrado: this.cofre.cifrar(segredo, `totp:${usuarioId}`),
          totpAtivadoEm: new Date(),
          totpUltimoPasso: passo,
          cadastro2faLiberado: false,
        })
        .where(
          and(
            eq(credenciaisEquipe.usuarioId, usuarioId),
            eq(credenciaisEquipe.cadastro2faLiberado, true),
            isNull(credenciaisEquipe.totpAtivadoEm),
          ),
        )
        .returning({ usuarioId: credenciaisEquipe.usuarioId });
      if (atualizadas.length === 0) return false;
      await this.gravarCodigosRecuperacao(tx, usuarioId, codigos);
      await registrarAuditoriaPlataforma(
        tx,
        { atorTipo: 'equipe', atorId: usuarioId, ...origem },
        { acao: 'auth.2fa_cadastrado' },
      );
      return true;
    });
    if (!ativou) throw new ForbiddenException('Cadastro do segundo fator não liberado.');

    const tokenSessao = await this.concluir(tokenPendente!, usuarioId, origem, 'totp');
    return { codigos, tokenSessao };
  }

  async sair(token: string | undefined, origem: Origem): Promise<void> {
    const usuarioId = await this.sessoes.encerrar('equipe', token);
    if (usuarioId) await this.auditar(usuarioId, origem, 'auth.saiu');
  }

  async sessao(usuarioId: string): Promise<SessaoEquipeResposta> {
    const [usuario] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({
          id: usuariosEquipe.id,
          nome: usuariosEquipe.nome,
          email: usuariosEquipe.email,
          papel: usuariosEquipe.papel,
        })
        .from(usuariosEquipe)
        .where(eq(usuariosEquipe.id, usuarioId)),
    );
    if (!usuario) throw new NotFoundException();
    const papel = papelEquipeSchema.parse(usuario.papel);
    return { usuario: { ...usuario, papel }, permissoes: [...PERMISSOES_POR_PAPEL_EQUIPE[papel]] };
  }

  // ------------------------------------------------------------------ apoio

  /** Limite por sessão pendente (5) e por usuário (10 em 15 min), certos ou errados. */
  private async contarTentativa(tokenPendente: string, usuarioId: string): Promise<void> {
    await this.limites.tentativaSegundoFator(usuarioId);
    if (!(await this.sessoes.contarTentativaPre2fa(tokenPendente))) {
      throw new UnauthorizedException('Muitas tentativas. Entre de novo.');
    }
  }

  /** Aceita só um passo maior que o último usado (UPDATE condicional): o mesmo código não vale duas vezes. */
  private async conferirTotp(usuarioId: string, codigo: string): Promise<boolean> {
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

  private async usarCodigoRecuperacao(usuarioId: string, codigo: string): Promise<boolean> {
    const hash = hashCodigoRecuperacao(this.limites.hmacRecuperacao, codigo);
    const usados = await this.banco.transacaoGlobal((tx) =>
      tx
        .update(codigosRecuperacaoEquipe)
        .set({ usadoEm: sql`now()` })
        .where(
          and(
            eq(codigosRecuperacaoEquipe.usuarioId, usuarioId),
            eq(codigosRecuperacaoEquipe.hash, hash),
            isNull(codigosRecuperacaoEquipe.usadoEm),
          ),
        )
        .returning({ id: codigosRecuperacaoEquipe.id }),
    );
    return usados.length === 1;
  }

  /** Gerar novos códigos invalida todos os anteriores. */
  private async gravarCodigosRecuperacao(
    tx: Parameters<Parameters<BancoPlataforma['transacaoGlobal']>[0]>[0],
    usuarioId: string,
    codigos: string[],
  ): Promise<void> {
    await tx
      .delete(codigosRecuperacaoEquipe)
      .where(eq(codigosRecuperacaoEquipe.usuarioId, usuarioId));
    await tx.insert(codigosRecuperacaoEquipe).values(
      codigos.map((codigo) => ({
        usuarioId,
        hash: hashCodigoRecuperacao(this.limites.hmacRecuperacao, codigo),
      })),
    );
  }

  /** Troca a sessão pendente pela sessão de equipe (token novo) e confere que o usuário segue ativo. */
  private async concluir(
    tokenPendente: string,
    usuarioId: string,
    origem: Origem,
    metodo: 'totp' | 'recuperacao',
  ): Promise<string> {
    await this.sessoes.encerrarPre2fa(tokenPendente);
    const [usuario] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({ ativo: usuariosEquipe.ativo })
        .from(usuariosEquipe)
        .where(eq(usuariosEquipe.id, usuarioId)),
    );
    if (!usuario?.ativo) throw new UnauthorizedException(CREDENCIAIS_INVALIDAS);
    const token = await this.sessoes.criar('equipe', usuarioId);
    await this.auditar(
      usuarioId,
      origem,
      metodo === 'totp' ? 'auth.entrou' : 'auth.codigo_recuperacao_usado',
      {
        metodo,
      },
    );
    return token;
  }
}
