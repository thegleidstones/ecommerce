import { Inject, Injectable } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { hashDoToken, tokenDaRedefinicao } from '../../infra/auth/token-link.js';
import { DestinatariosLojista } from '../../infra/banco/destinatarios-lojista.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { DesfechoEmail } from './emails-pedido.service.js';
import { EnvioPlataforma } from './envio-plataforma.service.js';
import { redefinirSenha } from './modelos/redefinir-senha.js';
import { senhaAlterada } from './modelos/senha-alterada.js';

/**
 * Link para redefinir a senha e aviso de senha alterada (etapa 6, fatia 3b; decisão 0010). A chave
 * de idempotência é o id do link, no primeiro, e o do evento, no segundo.
 */
@Injectable()
export class EmailsSenhaService {
  private readonly chaveSegredos: string;

  constructor(
    private readonly destinatarios: DestinatariosLojista,
    private readonly contexto: ContextoRequisicao,
    private readonly envio: EnvioPlataforma,
    @Inject(CONFIGURACAO) config: Configuracao,
  ) {
    if (!config.CHAVE_SEGREDOS) throw new Error('CHAVE_SEGREDOS não configurada.');
    this.chaveSegredos = config.CHAVE_SEGREDOS;
  }

  async enviarRedefinicao(redefinicaoId: string): Promise<DesfechoEmail> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const token = tokenDaRedefinicao(this.chaveSegredos, redefinicaoId);
    const pedido = await this.destinatarios.daRedefinicao(
      tenantId,
      redefinicaoId,
      hashDoToken(token),
    );
    if (!pedido) return this.envio.ignorar('redefinir_senha', redefinicaoId);
    return this.envio.enviar(
      'redefinir_senha',
      redefinicaoId,
      pedido.email,
      redefinirSenha({
        plataforma: this.envio.nome,
        link: this.envio.linkDoPainel(`/redefinir-senha#token=${token}`),
        expiraEm: pedido.expiraEm,
      }),
    );
  }

  async enviarSenhaAlterada(usuarioId: string, eventoId: string): Promise<DesfechoEmail> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const troca = await this.destinatarios.daSenhaAlterada(tenantId, usuarioId);
    if (!troca) return this.envio.ignorar('senha_alterada', eventoId);
    return this.envio.enviar(
      'senha_alterada',
      eventoId,
      troca.email,
      senhaAlterada({ plataforma: this.envio.nome, alteradaEm: troca.alteradaEm }),
    );
  }

  desistir(tipo: 'redefinir_senha' | 'senha_alterada', id: string, codigo: string): void {
    this.envio.desistir(tipo, id, codigo);
  }
}
