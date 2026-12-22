import { Inject, Injectable } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { hashDoToken, tokenDoConvite } from '../../infra/auth/token-link.js';
import { DestinatariosLojista } from '../../infra/banco/destinatarios-lojista.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { DesfechoEmail } from './emails-pedido.service.js';
import { EnvioPlataforma } from './envio-plataforma.service.js';
import { conviteDono } from './modelos/convite-dono.js';

/**
 * Convite do dono por e-mail (etapa 6, fatia 3a; decisão 0010). É um e-mail por convite: o id dele
 * é a chave de idempotência no provedor.
 */
@Injectable()
export class EmailsConviteService {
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

  async enviar(conviteId: string): Promise<DesfechoEmail> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const token = tokenDoConvite(this.chaveSegredos, conviteId);
    const convite = await this.destinatarios.doConvite(tenantId, conviteId, hashDoToken(token));
    if (!convite) return this.envio.ignorar('convite', conviteId);
    return this.envio.enviar(
      'convite',
      conviteId,
      convite.email,
      conviteDono({
        plataforma: this.envio.nome,
        lojaNome: convite.lojaNome,
        link: this.envio.linkDoPainel(`/definir-senha#convite=${token}`),
        expiraEm: convite.expiraEm,
      }),
    );
  }

  /** A equipe gera outro convite. */
  desistir(conviteId: string, codigo: string): void {
    this.envio.desistir('convite', conviteId, codigo);
  }
}
