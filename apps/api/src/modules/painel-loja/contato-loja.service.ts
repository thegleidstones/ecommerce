import { Injectable } from '@nestjs/common';
import type { ContatoLoja } from '@ecommerce/contratos';
import { eq, sql } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { contatoLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';

/**
 * E-mail de contato da loja (etapa 6, fatia 2b; decisão 0010): público no site e `Reply-To` dos
 * e-mails do pedido. Pode ser um endereço pessoal: nunca em log, evento ou auditoria.
 */
@Injectable()
export class ContatoLojaService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async ler(): Promise<ContatoLoja> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return { email: await this.banco.transacao((tx) => this.buscar(tx, tenantId)) };
  }

  /** Sem mudança: devolve o estado, sem escrever. */
  async salvar({ email }: ContatoLoja): Promise<ContatoLoja> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      // A linha precisa existir para ser travada: sem isso, duas primeiras gravações não se veriam.
      await tx.insert(contatoLoja).values({ tenantId }).onConflictDoNothing();
      const atual = await this.buscar(tx, tenantId, true);
      if (atual === email) return { email };
      const [linha] = await tx
        .update(contatoLoja)
        .set({ email })
        .where(eq(contatoLoja.tenantId, tenantId))
        // Em texto: o Date do JavaScript perde os microssegundos.
        .returning({ quando: sql<string>`${contatoLoja.updatedAt}::text` });
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: 'loja.contato_alterado',
        agregadoId: tenantId,
        dados: {},
        chaveIdempotencia: `loja.contato_alterado:${linha!.quando}`,
      });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'loja.contato_alterado',
        alvo: `loja:${tenantId}`,
        dados: {
          mudanca: atual === null ? 'definido' : email === null ? 'removido' : 'alterado',
        },
      });
      return { email };
    });
  }

  private async buscar(tx: Transacao, tenantId: string, travar = false): Promise<string | null> {
    const consulta = tx
      .select({ email: contatoLoja.email })
      .from(contatoLoja)
      .where(eq(contatoLoja.tenantId, tenantId));
    const [linha] = travar ? await consulta.for('update') : await consulta;
    return linha?.email ?? null;
  }
}
