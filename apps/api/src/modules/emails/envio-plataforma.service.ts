import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { type DesfechoEmail, REMETENTE_FALSO } from './emails-pedido.service.js';
import { type ConteudoEmail, remetenteDaLoja } from './modelos/base.js';
import {
  ErroProvedorEmail,
  PROVEDOR_EMAIL,
  type ProvedorEmail,
  type TipoEmail,
} from './provedor-email.js';

/** Usado só com o provedor falso, quando EMAIL_NOME_PLATAFORMA não foi definida. */
const PLATAFORMA_FALSA = 'Plataforma';

/**
 * Envio em nome da plataforma ao lojista (convite, redefinição e aviso de senha). Sem tabela: a
 * chave de idempotência no provedor evita repetir, e o desfecho vai ao log, só com ids. O log e os
 * erros nunca levam o endereço nem o link.
 */
@Injectable()
export class EnvioPlataforma {
  private readonly logger = new Logger(EnvioPlataforma.name);
  readonly nome: string;
  private readonly painelUrl: string;

  constructor(
    @Inject(PROVEDOR_EMAIL) private readonly provedor: ProvedorEmail,
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
  ) {
    if (!config.PAINEL_URL) throw new Error('PAINEL_URL não configurada.');
    this.painelUrl = config.PAINEL_URL.replace(/\/+$/, '');
    this.nome = config.EMAIL_NOME_PLATAFORMA ?? PLATAFORMA_FALSA;
  }

  /** `caminho` começa com `/`. O token vai no fragmento: não chega a servidores nem a logs. */
  linkDoPainel(caminho: string): string {
    return `${this.painelUrl}${caminho}`;
  }

  async enviar(
    tipo: TipoEmail,
    chaveIdempotencia: string,
    para: string,
    conteudo: ConteudoEmail,
  ): Promise<DesfechoEmail> {
    try {
      await this.provedor.enviar({
        chaveIdempotencia,
        tipo,
        remetente: remetenteDaLoja(this.nome, this.config.EMAIL_REMETENTE ?? REMETENTE_FALSO),
        para,
        responderPara: null,
        // Sem etiqueta, o webhook ignora a devolução: não há linha onde gravar.
        etiquetas: {},
        ...conteudo,
      });
    } catch (erro) {
      if (!(erro instanceof ErroProvedorEmail) || erro.repetivel) throw erro;
      this.desistir(tipo, chaveIdempotencia, erro.codigo);
      return 'falhou';
    }
    this.logger.log({ tipo, id: chaveIdempotencia }, 'e-mail da plataforma enviado');
    return 'enviado';
  }

  /** O fato que gerou o e-mail não vale mais, é de outra loja ou de outra CHAVE_SEGREDOS. */
  ignorar(tipo: TipoEmail, id: string): DesfechoEmail {
    this.logger.warn({ tipo, id }, 'e-mail da plataforma não enviado: não vale mais');
    return 'ignorado';
  }

  /** Recusa definitiva ou tentativas esgotadas: só o log. */
  desistir(tipo: TipoEmail, id: string, codigo: string): void {
    this.logger.warn({ tipo, id, codigo }, 'e-mail da plataforma não enviado');
  }
}
