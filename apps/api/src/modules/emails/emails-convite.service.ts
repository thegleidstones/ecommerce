import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { hashDoToken, tokenDoConvite } from '../../infra/auth/token-link.js';
import { DestinatariosLojista } from '../../infra/banco/destinatarios-lojista.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { type DesfechoEmail, REMETENTE_FALSO } from './emails-pedido.service.js';
import { remetenteDaLoja } from './modelos/base.js';
import { conviteDono } from './modelos/convite-dono.js';
import { ErroProvedorEmail, PROVEDOR_EMAIL, type ProvedorEmail } from './provedor-email.js';

/** Usado só com o provedor falso, quando EMAIL_NOME_PLATAFORMA não foi definida. */
const PLATAFORMA_FALSA = 'Plataforma';

/**
 * Convite do dono por e-mail (etapa 6, fatia 3a; decisão 0010). Sem tabela: é um e-mail por convite,
 * o id dele é a chave de idempotência no provedor e o desfecho vai ao log. O log e os erros nunca
 * levam o endereço nem o link.
 */
@Injectable()
export class EmailsConviteService {
  private readonly logger = new Logger(EmailsConviteService.name);
  private readonly chaveSegredos: string;
  private readonly painelUrl: string;

  constructor(
    private readonly destinatarios: DestinatariosLojista,
    private readonly contexto: ContextoRequisicao,
    @Inject(PROVEDOR_EMAIL) private readonly provedor: ProvedorEmail,
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
  ) {
    if (!config.CHAVE_SEGREDOS) throw new Error('CHAVE_SEGREDOS não configurada.');
    if (!config.PAINEL_URL) throw new Error('PAINEL_URL não configurada.');
    this.chaveSegredos = config.CHAVE_SEGREDOS;
    this.painelUrl = config.PAINEL_URL.replace(/\/+$/, '');
  }

  async enviar(conviteId: string): Promise<DesfechoEmail> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const token = tokenDoConvite(this.chaveSegredos, conviteId);
    const convite = await this.destinatarios.doConvite(tenantId, conviteId, hashDoToken(token));
    if (!convite) {
      // Usado, revogado, vencido, de outra loja ou criado com outra CHAVE_SEGREDOS.
      this.logger.warn({ conviteId }, 'convite não enviado: não vale mais ou não é desta loja');
      return 'ignorado';
    }

    const plataforma = this.config.EMAIL_NOME_PLATAFORMA ?? PLATAFORMA_FALSA;
    try {
      await this.provedor.enviar({
        chaveIdempotencia: conviteId,
        tipo: 'convite',
        remetente: remetenteDaLoja(plataforma, this.config.EMAIL_REMETENTE ?? REMETENTE_FALSO),
        para: convite.email,
        responderPara: null,
        // Sem etiqueta, o webhook ignora a devolução: não há linha onde gravar.
        etiquetas: {},
        ...conviteDono({
          plataforma,
          lojaNome: convite.lojaNome,
          // No fragmento: não chega a servidores nem a logs.
          link: `${this.painelUrl}/definir-senha#convite=${token}`,
          expiraEm: convite.expiraEm,
        }),
      });
    } catch (erro) {
      if (!(erro instanceof ErroProvedorEmail) || erro.repetivel) throw erro;
      this.desistir(conviteId, erro.codigo);
      return 'falhou';
    }
    this.logger.log({ conviteId }, 'convite enviado');
    return 'enviado';
  }

  /** Recusa definitiva ou tentativas esgotadas: só o log; a equipe gera outro convite. */
  desistir(conviteId: string, codigo: string): void {
    this.logger.warn({ conviteId, codigo }, 'convite não enviado');
  }
}
