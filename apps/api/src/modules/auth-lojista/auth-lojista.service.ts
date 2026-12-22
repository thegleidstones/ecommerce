import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';
import {
  BadRequestException,
  Inject,
  Logger,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  EntrarEntrada,
  DefinirSenhaEntrada,
  PedirRedefinicaoEntrada,
  RedefinirSenhaEntrada,
  SessaoLojistaResposta,
} from '@ecommerce/contratos';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { conferirSenha, gerarHashSenha } from '../../infra/auth/senhas.js';
import { SessoesService } from '../../infra/auth/sessoes.service.js';
import { hashDoToken, tokenDaRedefinicao } from '../../infra/auth/token-link.js';
import { CredenciaisLojista, type Origem } from '../../infra/banco/credenciais-lojista.service.js';
import { resumoDoErro } from '../../infra/erros/filtro-excecoes.js';

/** Resposta única para qualquer falha de login: não revela se o e-mail existe. */
const CREDENCIAIS_INVALIDAS = 'E-mail ou senha incorretos.';

/** Tempo mínimo da resposta de "esqueci a senha": gravar o pedido leva mais que não achar a conta. */
const RESPOSTA_MINIMA_MS = 500;

@Injectable()
export class AuthLojistaService {
  private readonly logger = new Logger(AuthLojistaService.name);
  private readonly chaveSegredos: string;

  constructor(
    private readonly credenciais: CredenciaisLojista,
    private readonly sessoes: SessoesService,
    private readonly limites: LimitesService,
    @Inject(CONFIGURACAO) configuracao: Configuracao,
  ) {
    if (!configuracao.CHAVE_SEGREDOS) throw new Error('CHAVE_SEGREDOS não configurada.');
    this.chaveSegredos = configuracao.CHAVE_SEGREDOS;
  }

  /** Confere e-mail e senha e devolve o token da sessão nova (vai só no cookie). */
  async entrar(entrada: EntrarEntrada, origem: Origem): Promise<string> {
    const liberar = await this.limites.antesDoLogin('lojista', entrada.email, origem.ip);
    try {
      const credencial = await this.credenciais.paraLogin(entrada.email);
      const valida = await conferirSenha(credencial?.hashSenha ?? null, entrada.senha);
      if (!credencial || !valida) {
        await this.limites.falhaDeLogin('lojista', entrada.email);
        // Fora do caminho da resposta: o tempo não revela se o e-mail existe.
        if (credencial) {
          this.emSegundoPlano(
            this.credenciais.registrar(
              credencial.usuarioId,
              'auth.falhou',
              'senha_incorreta',
              origem,
            ),
          );
        }
        throw new UnauthorizedException(CREDENCIAIS_INVALIDAS);
      }
      await this.limites.sucessoDeLogin('lojista', entrada.email);
      const token = await this.sessoes.criar('lojista', credencial.usuarioId);
      // A senha pode ter sido trocada enquanto era conferida: se a troca terminou antes de a sessão
      // nascer, a revogação não a alcança. Se terminar depois desta leitura, alcança.
      const atual = await this.credenciais.paraLogin(entrada.email);
      if (atual?.hashSenha !== credencial.hashSenha) {
        await this.sessoes.encerrar('lojista', token);
        throw new UnauthorizedException(CREDENCIAIS_INVALIDAS);
      }
      await this.credenciais.registrar(credencial.usuarioId, 'auth.entrou', null, origem);
      return token;
    } finally {
      await liberar();
    }
  }

  private emSegundoPlano(tarefa: Promise<unknown>): void {
    tarefa.catch((erro: unknown) => {
      this.logger.error(resumoDoErro(erro), 'falha ao auditar o login');
    });
  }

  async sair(token: string | undefined, origem: Origem): Promise<void> {
    const usuarioId = await this.sessoes.encerrar('lojista', token);
    if (usuarioId) await this.credenciais.registrar(usuarioId, 'auth.saiu', null, origem);
  }

  async sessao(usuarioId: string): Promise<SessaoLojistaResposta> {
    const usuario = await this.credenciais.lojistaPorId(usuarioId);
    if (!usuario) throw new NotFoundException();
    return { usuario, lojas: await this.credenciais.lojasDoUsuario(usuarioId) };
  }

  /**
   * Primeira senha pelo convite. Uso único; nunca sobrescreve senha existente (a função do banco
   * recusa). Qualquer falha tem a mesma resposta. Depois, todas as sessões do usuário são revogadas.
   */
  async definirSenha(entrada: DefinirSenhaEntrada, origem: Origem): Promise<void> {
    await this.limites.porIp('convite', origem.ip);
    const tokenHash = hashDoToken(entrada.convite);
    const hashSenha = await gerarHashSenha(entrada.senha);
    const usuarioId = await this.credenciais.definirSenhaPorConvite(tokenHash, hashSenha, origem);
    if (!usuarioId) throw new BadRequestException('Convite inválido ou vencido.');
    await this.sessoes.revogarTodas('lojista', usuarioId);
  }

  /** Pede o link por e-mail. Resposta e tempo iguais com conta, sem conta, sem senha ou no teto. */
  async pedirRedefinicao(entrada: PedirRedefinicaoEntrada, origem: Origem): Promise<void> {
    await this.limites.porIp('esqueci-senha', origem.ip, 10);
    const id = randomUUID();
    const tokenHash = hashDoToken(tokenDaRedefinicao(this.chaveSegredos, id));
    const minimo = esperar(RESPOSTA_MINIMA_MS);
    try {
      await this.credenciais.solicitarRedefinicao(entrada.email, id, tokenHash, origem);
    } finally {
      await minimo;
    }
  }

  /**
   * Senha nova pelo link do e-mail, de uso único. Revoga todas as sessões e zera o atraso de login
   * da conta: quem errou a senha antiga várias vezes entra logo com a nova.
   */
  async redefinirSenha(entrada: RedefinirSenhaEntrada, origem: Origem): Promise<void> {
    await this.limites.porIp('redefinir-senha', origem.ip);
    const hashSenha = await gerarHashSenha(entrada.senha);
    const usuarioId = await this.credenciais.redefinirSenhaPorLink(
      hashDoToken(entrada.token),
      hashSenha,
      origem,
    );
    if (!usuarioId) throw new BadRequestException('Link inválido ou vencido.');
    await this.sessoes.revogarTodas('lojista', usuarioId);
    try {
      const usuario = await this.credenciais.lojistaPorId(usuarioId);
      if (usuario) await this.limites.liberarConta('lojista', usuario.email);
    } catch (erro) {
      // A troca já vale: um erro aqui faria a pessoa repetir um link que não serve mais.
      this.logger.error(resumoDoErro(erro), 'falha ao liberar a conta do atraso');
    }
  }
}
