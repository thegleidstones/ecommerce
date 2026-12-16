import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Logger,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  EntrarEntrada,
  DefinirSenhaEntrada,
  SessaoLojistaResposta,
} from '@ecommerce/contratos';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { conferirSenha, gerarHashSenha } from '../../infra/auth/senhas.js';
import { SessoesService } from '../../infra/auth/sessoes.service.js';
import { CredenciaisLojista, type Origem } from '../../infra/banco/credenciais-lojista.service.js';
import { resumoDoErro } from '../../infra/erros/filtro-excecoes.js';

/** Resposta única para qualquer falha de login: não revela se o e-mail existe. */
const CREDENCIAIS_INVALIDAS = 'E-mail ou senha incorretos.';

@Injectable()
export class AuthLojistaService {
  private readonly logger = new Logger(AuthLojistaService.name);

  constructor(
    private readonly credenciais: CredenciaisLojista,
    private readonly sessoes: SessoesService,
    private readonly limites: LimitesService,
  ) {}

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
    const tokenHash = createHash('sha256').update(entrada.convite).digest('hex');
    const hashSenha = await gerarHashSenha(entrada.senha);
    const usuarioId = await this.credenciais.definirSenhaPorConvite(tokenHash, hashSenha, origem);
    if (!usuarioId) throw new BadRequestException('Convite inválido ou vencido.');
    await this.sessoes.revogarTodas('lojista', usuarioId);
  }
}
