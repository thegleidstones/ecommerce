import { Body, Controller, Get, Header, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  type CadastroTotpResposta,
  type CodigosRecuperacaoResposta,
  type ConfirmarTotpEntrada,
  confirmarTotpEntradaSchema,
  type DefinirSenhaEquipeEntrada,
  definirSenhaEquipeEntradaSchema,
  type EntrarEntrada,
  entrarEntradaSchema,
  type EntrarResposta,
  type GerarCodigosEntrada,
  gerarCodigosEntradaSchema,
  type SegundoFatorEntrada,
  segundoFatorEntradaSchema,
  type SessaoEquipeResposta,
  type TrocarSenhaEntrada,
  trocarSenhaEntradaSchema,
} from '@ecommerce/contratos';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { COOKIES, opcoesCookie } from '../../infra/auth/cookies.js';
import { Publica } from '../../infra/auth/decoradores.js';
import { SessaoEquipe } from '../../infra/plataforma/decoradores.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { MasterAuthService } from './master-auth.service.js';
import { type Origem, SegundoFatorService } from './segundo-fator.service.js';

function origem(requisicao: FastifyRequest): Origem {
  return { requestId: requisicao.id ?? null, ip: requisicao.ip ?? null };
}

/**
 * Login do Master. Cookies de sessão sem validade fixa (somem ao fechar o navegador) e de vida
 * curta no Redis (30 min de inatividade, 12 h no máximo).
 */
@Controller('master/auth')
export class MasterAuthController {
  constructor(
    private readonly auth: MasterAuthService,
    private readonly fator: SegundoFatorService,
  ) {}

  @Post('entrar')
  @Publica()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async entrar(
    @Body(new ValidacaoZod(entrarEntradaSchema)) entrada: EntrarEntrada,
    @Req() requisicao: FastifyRequest,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<EntrarResposta> {
    const { etapa, tokenPendente } = await this.auth.entrar(entrada, origem(requisicao));
    resposta.setCookie(COOKIES.pre2faEquipe, tokenPendente, opcoesCookie());
    return { etapa };
  }

  @Post('segundo-fator')
  @Publica()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async segundoFator(
    @Body(new ValidacaoZod(segundoFatorEntradaSchema)) entrada: SegundoFatorEntrada,
    @Req() requisicao: FastifyRequest,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<EntrarResposta> {
    const token = await this.auth.segundoFator(
      requisicao.cookies[COOKIES.pre2faEquipe],
      entrada.codigo,
      origem(requisicao),
    );
    resposta.clearCookie(COOKIES.pre2faEquipe, opcoesCookie());
    resposta.setCookie(COOKIES.equipe, token, opcoesCookie());
    return { etapa: 'concluido' };
  }

  @Post('segundo-fator/cadastro')
  @Publica()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  iniciarCadastro(@Req() requisicao: FastifyRequest): Promise<CadastroTotpResposta> {
    return this.auth.iniciarCadastro(requisicao.cookies[COOKIES.pre2faEquipe]);
  }

  /** Os códigos de recuperação aparecem só nesta resposta. */
  @Post('segundo-fator/confirmar')
  @Publica()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async confirmarCadastro(
    @Body(new ValidacaoZod(confirmarTotpEntradaSchema)) entrada: ConfirmarTotpEntrada,
    @Req() requisicao: FastifyRequest,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<CodigosRecuperacaoResposta> {
    const { codigos, tokenSessao } = await this.auth.confirmarCadastro(
      requisicao.cookies[COOKIES.pre2faEquipe],
      entrada.codigo,
      origem(requisicao),
    );
    resposta.clearCookie(COOKIES.pre2faEquipe, opcoesCookie());
    resposta.setCookie(COOKIES.equipe, tokenSessao, opcoesCookie());
    return { codigos };
  }

  @Post('sair')
  @Publica()
  @HttpCode(204)
  async sair(
    @Req() requisicao: FastifyRequest,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<void> {
    await this.auth.sair(requisicao.cookies[COOKIES.equipe], origem(requisicao));
    resposta.clearCookie(COOKIES.equipe, opcoesCookie());
    resposta.clearCookie(COOKIES.pre2faEquipe, opcoesCookie());
  }

  @Get('sessao')
  @SessaoEquipe()
  @Header('Cache-Control', 'no-store')
  sessao(@Req() requisicao: FastifyRequest): Promise<SessaoEquipeResposta> {
    return this.auth.sessao(requisicao.principal!.id);
  }

  /** Senha pelo link do administrador. Não abre sessão: a pessoa entra em seguida. */
  @Post('definir-senha')
  @Publica()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async definirSenha(
    @Body(new ValidacaoZod(definirSenhaEquipeEntradaSchema)) entrada: DefinirSenhaEquipeEntrada,
    @Req() requisicao: FastifyRequest,
  ): Promise<void> {
    await this.auth.definirSenha(entrada, origem(requisicao));
  }

  /** Este navegador ganha uma sessão nova; as outras caem. */
  @Post('trocar-senha')
  @SessaoEquipe()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async trocarSenha(
    @Body(new ValidacaoZod(trocarSenhaEntradaSchema)) entrada: TrocarSenhaEntrada,
    @Req() requisicao: FastifyRequest,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<void> {
    const token = await this.auth.trocarSenha(
      requisicao.principal!.id,
      entrada,
      origem(requisicao),
    );
    resposta.setCookie(COOKIES.equipe, token, opcoesCookie());
  }

  /** Códigos novos no lugar dos antigos. Aparecem só nesta resposta. */
  @Post('codigos-recuperacao')
  @SessaoEquipe()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async gerarCodigos(
    @Body(new ValidacaoZod(gerarCodigosEntradaSchema)) entrada: GerarCodigosEntrada,
    @Req() requisicao: FastifyRequest,
  ): Promise<CodigosRecuperacaoResposta> {
    return {
      codigos: await this.fator.trocarCodigosRecuperacao(
        requisicao.principal!.id,
        entrada.codigo,
        origem(requisicao),
      ),
    };
  }
}
