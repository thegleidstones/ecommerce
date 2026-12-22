import { Body, Controller, Get, Header, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  type DefinirSenhaEntrada,
  definirSenhaEntradaSchema,
  type EntrarEntrada,
  entrarEntradaSchema,
  type EntrarResposta,
  type PedirRedefinicaoEntrada,
  pedirRedefinicaoEntradaSchema,
  type RedefinirSenhaEntrada,
  redefinirSenhaEntradaSchema,
  type SessaoLojistaResposta,
  type TrocarSenhaEntrada,
  trocarSenhaEntradaSchema,
} from '@ecommerce/contratos';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { COOKIES, opcoesCookie } from '../../infra/auth/cookies.js';
import { Publica, SessaoLojista } from '../../infra/auth/decoradores.js';
import { VALIDADE } from '../../infra/auth/sessoes.service.js';
import type { Origem } from '../../infra/banco/credenciais-lojista.service.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { AuthLojistaService } from './auth-lojista.service.js';

function origem(requisicao: FastifyRequest): Origem {
  return { requestId: requisicao.id ?? null, ip: requisicao.ip ?? null };
}

/** Login do painel do lojista. A sessão vai num cookie HttpOnly; o token nunca aparece no corpo. */
@Controller('painel/auth')
export class AuthLojistaController {
  constructor(private readonly auth: AuthLojistaService) {}

  @Post('entrar')
  @Publica()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async entrar(
    @Body(new ValidacaoZod(entrarEntradaSchema)) entrada: EntrarEntrada,
    @Req() requisicao: FastifyRequest,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<EntrarResposta> {
    const token = await this.auth.entrar(entrada, origem(requisicao));
    resposta.setCookie(COOKIES.lojista, token, opcoesCookie(VALIDADE.lojista.absolutaMs / 1000));
    return { etapa: 'concluido' };
  }

  /** Sempre responde 204 e apaga o cookie, mesmo sem sessão válida. */
  @Post('sair')
  @Publica()
  @HttpCode(204)
  async sair(
    @Req() requisicao: FastifyRequest,
    @Res({ passthrough: true }) resposta: FastifyReply,
  ): Promise<void> {
    await this.auth.sair(requisicao.cookies[COOKIES.lojista], origem(requisicao));
    resposta.clearCookie(COOKIES.lojista, opcoesCookie());
  }

  @Get('sessao')
  @SessaoLojista()
  @Header('Cache-Control', 'no-store')
  sessao(@Req() requisicao: FastifyRequest): Promise<SessaoLojistaResposta> {
    return this.auth.sessao(requisicao.principal!.id);
  }

  @Post('definir-senha')
  @Publica()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async definirSenha(
    @Body(new ValidacaoZod(definirSenhaEntradaSchema)) entrada: DefinirSenhaEntrada,
    @Req() requisicao: FastifyRequest,
  ): Promise<void> {
    await this.auth.definirSenha(entrada, origem(requisicao));
  }

  /** Sempre 204, com ou sem conta. */
  @Post('esqueci-senha')
  @Publica()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async esqueciSenha(
    @Body(new ValidacaoZod(pedirRedefinicaoEntradaSchema)) entrada: PedirRedefinicaoEntrada,
    @Req() requisicao: FastifyRequest,
  ): Promise<void> {
    await this.auth.pedirRedefinicao(entrada, origem(requisicao));
  }

  @Post('redefinir-senha')
  @Publica()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async redefinirSenha(
    @Body(new ValidacaoZod(redefinirSenhaEntradaSchema)) entrada: RedefinirSenhaEntrada,
    @Req() requisicao: FastifyRequest,
  ): Promise<void> {
    await this.auth.redefinirSenha(entrada, origem(requisicao));
  }

  /** Este navegador ganha uma sessão nova; as outras caem. */
  @Post('trocar-senha')
  @SessaoLojista()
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
    resposta.setCookie(COOKIES.lojista, token, opcoesCookie(VALIDADE.lojista.absolutaMs / 1000));
  }
}
