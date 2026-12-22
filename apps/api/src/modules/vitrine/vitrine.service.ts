import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { lojaVitrineSchema, type LojaVitrine } from '@ecommerce/contratos';
import { eq } from 'drizzle-orm';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { contatoLoja, temasLoja, tenants } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { lerTemaGravado, temaParaVitrine } from '../aparencia/tema.leitura.js';

/** Leituras públicas da vitrine, sempre na loja resolvida pelo GuardVitrine (RLS). */
@Injectable()
export class VitrineService {
  private readonly logger = new Logger(VitrineService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
  ) {}

  /** A loja, o contato e o tema publicado (o padrão, se ela nunca publicou). */
  async loja(): Promise<LojaVitrine> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const loja = await this.banco.transacao(async (tx) => {
      const [linha] = await tx
        .select({
          id: tenants.id,
          nome: tenants.nome,
          subdominio: tenants.subdominio,
          emailContato: contatoLoja.email,
          temaPublicado: temasLoja.publicado,
          versaoTema: temasLoja.versao,
        })
        .from(tenants)
        .leftJoin(temasLoja, eq(temasLoja.tenantId, tenants.id))
        .leftJoin(contatoLoja, eq(contatoLoja.tenantId, tenants.id))
        .where(eq(tenants.id, tenantId));
      if (!linha) return null;
      const { temaPublicado, versaoTema, ...dados } = linha;
      const tema = temaPublicado === null ? null : lerTemaGravado(temaPublicado);
      if (temaPublicado !== null && !tema) {
        this.logger.warn({ tenantId }, 'tema publicado fora do schema atual; usando o padrão');
      }
      return {
        ...dados,
        tema: await temaParaVitrine(tx, tema, versaoTema ?? 0, this.config.IMAGENS_URL_PUBLICA),
      };
    });
    if (!loja) throw new NotFoundException('Loja não encontrada.');
    return lojaVitrineSchema.parse(loja);
  }
}
