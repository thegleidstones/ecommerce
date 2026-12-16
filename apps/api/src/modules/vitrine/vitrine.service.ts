import { Injectable, NotFoundException } from '@nestjs/common';
import { lojaVitrineSchema, type LojaVitrine } from '@ecommerce/contratos';
import { eq } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { tenants } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';

/** Leituras públicas da vitrine, sempre na loja resolvida pelo GuardVitrine (RLS). */
@Injectable()
export class VitrineService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async loja(): Promise<LojaVitrine> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select({ id: tenants.id, nome: tenants.nome, subdominio: tenants.subdominio })
        .from(tenants)
        .where(eq(tenants.id, tenantId)),
    );
    if (!linha) throw new NotFoundException('Loja não encontrada.');
    return lojaVitrineSchema.parse(linha);
  }
}
