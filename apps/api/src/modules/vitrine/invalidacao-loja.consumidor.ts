import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { tenants } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import { EVENTO_LOJA_REATIVADA, EVENTO_LOJA_SUSPENSA } from '../master-lojas/eventos-loja.js';
import { ResolucaoLojaService } from './resolucao-loja.service.js';

/**
 * Limpa de novo o cache do endereço e da vitrine quando a loja é suspensa ou reativada. O Master já
 * limpou depois do COMMIT, mas uma leitura que começou antes dele pode ter regravado `ativa`, que
 * valeria por até 300 s. Idempotente (DEL): se o
 * Redis falhar, a fila repete. A loja vem do contexto do job, nunca dos dados do evento.
 */
@Injectable()
export class InvalidacaoLojaConsumidor implements ConsumidorEvento {
  readonly nome = 'invalidacao-loja';
  readonly tipos: readonly string[] = [EVENTO_LOJA_SUSPENSA, EVENTO_LOJA_REATIVADA];

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly resolucao: ResolucaoLojaService,
  ) {}

  async tratar(): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [loja] = await this.banco.transacao((tx) =>
      tx.select({ subdominio: tenants.subdominio }).from(tenants).where(eq(tenants.id, tenantId)),
    );
    if (loja) await this.resolucao.apagarCache(loja.subdominio, tenantId);
  }
}
