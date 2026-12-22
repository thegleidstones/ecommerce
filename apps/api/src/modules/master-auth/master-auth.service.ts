import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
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
  type DefinirSenhaEquipeEntrada,
  type EntrarEntrada,
  type EtapaEntrada,
  PERMISSOES_POR_PAPEL_EQUIPE,
  papelEquipeSchema,
  type SessaoEquipeResposta,
  type TrocarSenhaEntrada,
} from '@ecommerce/contratos';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import {
  registrarAuditoriaPlataforma,
  type AutorRegistro,
} from '../../infra/auditoria/auditoria.js';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../infra/auth/cofre-segredos.js';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { conferirSenha, gerarHashSenha } from '../../infra/auth/senhas.js';
import { type SessaoPre2fa, SessoesService } from '../../infra/auth/sessoes.service.js';
import { hashDoToken } from '../../infra/auth/token-link.js';
import { novoSegredoTotp, passoDoCodigo } from '../../infra/auth/totp.js';
import { credenciaisEquipe, usuariosEquipe } from '../../infra/banco/schema/index.js';
import { resumoDoErro } from '../../infra/erros/filtro-excecoes.js';
import {
  revogarLinksAbertos,
  travarPessoa,
  usarLinkAcesso,
} from '../../infra/plataforma/acesso-equipe.js';
import { BancoPlataforma } from '../../infra/plataforma/banco-plataforma.service.js';
import { type Origem, SegundoFatorService } from './segundo-fator.service.js';

const CREDENCIAIS_INVALIDAS = 'E-mail ou senha incorretos.';
const SESSAO_PENDENTE_EXPIRADA = 'A verificação expirou. Entre de novo.';

/** 400 no campo, nunca 401: no Master, 401 leva à tela de entrada. */
const senhaAtualIncorreta = () =>
  new BadRequestException({
    mensagem: 'Dados inválidos.',
    problemas: [{ campo: 'senhaAtual', mensagem: 'Senha atual incorreta.' }],
  });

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
    private readonly fator: SegundoFatorService,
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
    const [encontrado] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({ id: usuariosEquipe.id })
        .from(usuariosEquipe)
        .where(eq(usuariosEquipe.email, entrada.email)),
    );
    // A versão vem antes do hash: uma troca de senha ou desativação a partir daqui derruba a sessão
    // pendente. Sem conta, os mesmos passos com um id qualquer: o tempo não revela se ela existe.
    const id = encontrado?.id ?? randomUUID();
    const versao = await this.sessoes.versaoAtual('equipe', id);
    const [usuario] = await this.banco.transacaoGlobal((tx) =>
      tx
        .select({
          id: usuariosEquipe.id,
          ativo: usuariosEquipe.ativo,
          hashSenha: credenciaisEquipe.hashSenha,
          totpAtivadoEm: credenciaisEquipe.totpAtivadoEm,
          cadastroLiberado: credenciaisEquipe.cadastro2faLiberado,
          bloqueadoEm: credenciaisEquipe.segundoFatorBloqueadoEm,
        })
        .from(usuariosEquipe)
        .leftJoin(credenciaisEquipe, eq(credenciaisEquipe.usuarioId, usuariosEquipe.id))
        .where(eq(usuariosEquipe.id, id)),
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

    // Só depois da senha certa: a resposta não revela a conta a quem não a tem.
    if (usuario.bloqueadoEm) {
      await this.auditar(usuario.id, origem, 'auth.falhou', { motivo: 'segundo_fator_bloqueado' });
      throw new ForbiddenException(
        'Conta bloqueada por excesso de códigos errados. Peça um novo link a um administrador.',
      );
    }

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
      versao,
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
      ? await this.fator.conferirTotp(pendente.usuarioId, codigo)
      : await this.fator.usarCodigoRecuperacao(pendente.usuarioId, codigo);
    if (!valido) {
      await this.fator.registrarErro(pendente.usuarioId, origem);
      throw new UnauthorizedException('Código incorreto.');
    }
    return this.concluir(tokenPendente!, pendente, origem, porTotp ? 'totp' : 'recuperacao');
  }

  /**
   * Primeiro cadastro do TOTP: só com a senha conferida e o cadastro liberado pelo uso de um link
   * (a semente libera os usuários de exemplo). Gera o segredo, guardado cifrado na sessão pendente até a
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

    const codigos = await this.banco.transacaoGlobal(async (tx) => {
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
      if (atualizadas.length === 0) return null;
      const gerados = await this.fator.gravarCodigosRecuperacao(tx, usuarioId);
      await registrarAuditoriaPlataforma(
        tx,
        { atorTipo: 'equipe', atorId: usuarioId, ...origem },
        { acao: 'auth.2fa_cadastrado' },
      );
      return gerados;
    });
    if (!codigos) throw new ForbiddenException('Cadastro do segundo fator não liberado.');

    const tokenSessao = await this.concluir(tokenPendente!, pendente, origem, 'totp');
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

  /**
   * Senha pelo link que o administrador entregou, de uso único: primeira senha, senha esquecida,
   * segundo fator refeito ou conta bloqueada. Derruba as sessões e zera os limites da conta.
   */
  async definirSenha(entrada: DefinirSenhaEquipeEntrada, origem: Origem): Promise<void> {
    await this.limites.porIp('link-equipe', origem.ip);
    const hashSenha = await gerarHashSenha(entrada.senha);
    const pessoa = await this.banco.transacaoGlobal((tx) =>
      usarLinkAcesso(tx, hashDoToken(entrada.token), hashSenha, origem),
    );
    if (!pessoa) throw new BadRequestException('Link inválido ou vencido.');
    await this.sessoes.revogarTodas('equipe', pessoa.id);
    try {
      await this.limites.liberarConta('equipe', pessoa.email);
      await this.limites.liberarSegundoFator(pessoa.id);
    } catch (erro) {
      // A senha já vale: um erro aqui faria a pessoa repetir um link que não serve mais.
      this.logger.error(resumoDoErro(erro), 'falha ao zerar os limites da conta');
    }
  }

  /**
   * Troca de quem já entrou, com os limites do login: uma sessão roubada não serve para adivinhar a
   * senha. Revoga todas as sessões e os links abertos e devolve o token da nova, só deste navegador.
   */
  async trocarSenha(
    usuarioId: string,
    entrada: TrocarSenhaEntrada,
    origem: Origem,
  ): Promise<string> {
    const { usuario } = await this.sessao(usuarioId);
    const liberar = await this.limites.antesDoLogin('equipe', usuario.email, origem.ip);
    try {
      const versao = await this.sessoes.versaoAtual('equipe', usuarioId);
      const [credencial] = await this.banco.transacaoGlobal((tx) =>
        tx
          .select({ hashSenha: credenciaisEquipe.hashSenha })
          .from(credenciaisEquipe)
          .where(eq(credenciaisEquipe.usuarioId, usuarioId)),
      );
      if (!credencial || !(await conferirSenha(credencial.hashSenha, entrada.senhaAtual))) {
        await this.limites.falhaDeLogin('equipe', usuario.email);
        await this.auditar(usuarioId, origem, 'auth.falhou', { motivo: 'senha_incorreta' });
        throw senhaAtualIncorreta();
      }
      const hashSenha = await gerarHashSenha(entrada.senhaNova);
      if (!(await this.gravarTroca(usuarioId, credencial.hashSenha, hashSenha, origem))) {
        throw senhaAtualIncorreta();
      }
      await this.limites.sucessoDeLogin('equipe', usuario.email);
      // Outra revogação desde a leitura da versão (link usado, desativação): sem sessão nova.
      const nova = await this.sessoes.revogarTodas('equipe', usuarioId);
      if (nova !== versao + 1) throw new UnauthorizedException(SESSAO_PENDENTE_EXPIRADA);
      return await this.sessoes.criar('equipe', usuarioId, nova);
    } finally {
      await liberar();
    }
  }

  /**
   * Só vale se a senha ainda for a conferida e o segundo fator seguir ativo: refeito ou bloqueado por
   * um administrador nesse instante, a sessão que pediu a troca já não deveria valer.
   */
  private gravarTroca(
    usuarioId: string,
    hashConferido: string,
    hashNovo: string,
    origem: Origem,
  ): Promise<boolean> {
    return this.banco.transacaoGlobal(async (tx) => {
      const pessoa = await travarPessoa(tx, usuarioId);
      if (!pessoa?.ativo) return false;
      const trocadas = await tx
        .update(credenciaisEquipe)
        .set({ hashSenha: hashNovo })
        .where(
          and(
            eq(credenciaisEquipe.usuarioId, usuarioId),
            eq(credenciaisEquipe.hashSenha, hashConferido),
            isNotNull(credenciaisEquipe.totpAtivadoEm),
            isNull(credenciaisEquipe.segundoFatorBloqueadoEm),
          ),
        )
        .returning({ usuarioId: credenciaisEquipe.usuarioId });
      if (trocadas.length === 0) return false;
      await revogarLinksAbertos(tx, usuarioId);
      await registrarAuditoriaPlataforma(
        tx,
        { atorTipo: 'equipe', atorId: usuarioId, ...origem },
        { acao: 'senha.alterada' },
      );
      return true;
    });
  }

  // ------------------------------------------------------------------ apoio

  /** Limite por sessão pendente (5) e por usuário (10 em 15 min), certos ou errados. */
  private async contarTentativa(tokenPendente: string, usuarioId: string): Promise<void> {
    await this.limites.tentativaSegundoFator(usuarioId);
    if (!(await this.sessoes.contarTentativaPre2fa(tokenPendente))) {
      throw new UnauthorizedException('Muitas tentativas. Entre de novo.');
    }
  }

  /**
   * Troca a sessão pendente pela sessão de equipe (token novo) e confere que o usuário segue ativo.
   * A sessão nasce com a versão da pendente: uma revogação no meio do caminho já a invalida.
   */
  private async concluir(
    tokenPendente: string,
    { usuarioId, versao }: SessaoPre2fa,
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
    const token = await this.sessoes.criar('equipe', usuarioId, versao);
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
