import { ForbiddenException, Injectable } from '@nestjs/common';
import type { AvisosConta } from '@ecommerce/contratos';
import { and, eq } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { membrosLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';

const COLUNAS = { pedidoPago: membrosLoja.avisarPedidoPago };

/**
 * Avisos por e-mail que a pessoa pode desligar, por loja (etapa 6, fatia 4c; decisão 0010). A pessoa
 * e a loja vêm sempre do contexto. Sem auditoria: é preferência pessoal.
 */
@Injectable()
export class AvisosContaService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async ler(): Promise<AvisosConta> {
    const [linha] = await this.banco.transacao((tx) =>
      tx.select(COLUNAS).from(membrosLoja).where(this.daPessoa()),
    );
    return this.exigir(linha);
  }

  async salvar({ pedidoPago }: AvisosConta): Promise<AvisosConta> {
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .update(membrosLoja)
        .set({ avisarPedidoPago: pedidoPago })
        .where(this.daPessoa())
        .returning(COLUNAS),
    );
    return this.exigir(linha);
  }

  private daPessoa() {
    const ator = this.contexto.atual()?.ator;
    if (ator?.tipo !== 'lojista') throw new ForbiddenException();
    return and(
      eq(membrosLoja.tenantId, this.contexto.tenantIdObrigatorio()),
      eq(membrosLoja.usuarioId, ator.id),
    );
  }

  /** Sem linha: a pessoa saiu da loja depois de o guard conferir o vínculo. */
  private exigir(linha: AvisosConta | undefined): AvisosConta {
    if (!linha) throw new ForbiddenException();
    return linha;
  }
}
