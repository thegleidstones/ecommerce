import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  CadastrarLojaEntrada,
  DocumentoLojaResposta,
  ListaLojasResposta,
  ListarLojasConsulta,
  LojaResposta,
} from '@ecommerce/contratos';
import { and, count, desc, eq, ilike, ne, or, type SQL } from 'drizzle-orm';
import {
  autorDoContexto,
  registrarAuditoriaLoja,
  registrarAuditoriaPlataforma,
} from '../../infra/auditoria/auditoria.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import { outboxEventos, tenants } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { BancoPlataforma } from '../../infra/plataforma/banco-plataforma.service.js';
import { escaparLike, paraLojaResposta } from './master-lojas.mapeamento.js';

@Injectable()
export class MasterLojasService {
  constructor(
    private readonly banco: BancoPlataforma,
    private readonly contexto: ContextoRequisicao,
  ) {}

  private autor() {
    return autorDoContexto(this.contexto.atual());
  }

  /** Cadastra a loja como "pendente". O histórico fica na própria loja (auditoria_loja). */
  async cadastrar(entrada: CadastrarLojaEntrada): Promise<LojaResposta> {
    const id = randomUUID();
    try {
      return await this.banco.transacaoNaLoja(id, async (tx) => {
        const [loja] = await tx
          .insert(tenants)
          .values({ id, ...entrada })
          .returning();
        await registrarAuditoriaLoja(tx, this.autor(), id, {
          acao: 'loja.cadastrada',
          alvo: `loja:${id}`,
          dados: { campos: ['nome', 'subdominio', 'documento'], status_novo: 'pendente' },
        });
        return paraLojaResposta(loja!);
      });
    } catch (erro) {
      if (violouUnicidade(erro, 'tenants_subdominio_key')) {
        throw new ConflictException('Este subdomínio já está em uso.');
      }
      throw erro;
    }
  }

  /**
   * Ativa a loja. Idempotente: a linha é travada (FOR UPDATE) e só uma ativação muda o estado e grava
   * o evento loja.ativada no outbox, na mesma transação. Chamar de novo devolve a loja sem novo evento.
   */
  ativar(id: string): Promise<LojaResposta> {
    return this.banco.transacaoNaLoja(id, async (tx) => {
      const [atual] = await tx.select().from(tenants).where(eq(tenants.id, id)).for('update');
      if (!atual) throw new NotFoundException();
      if (atual.status === 'ativa') return paraLojaResposta(atual);

      const [ativada] = await tx
        .update(tenants)
        .set({ status: 'ativa', ativadaEm: new Date() })
        .where(and(eq(tenants.id, id), ne(tenants.status, 'ativa')))
        .returning();
      if (!ativada) return paraLojaResposta(atual);

      const eventoId = randomUUID();
      await tx.insert(outboxEventos).values({
        id: eventoId,
        tenantId: id,
        tipo: 'loja.ativada',
        agregadoId: id,
        dados: { tenantId: id, ativadaEm: ativada.ativadaEm!.toISOString() },
        chaveIdempotencia: `loja.ativada:${id}:${ativada.ativadaEm!.toISOString()}`,
      });
      await registrarAuditoriaLoja(tx, this.autor(), id, {
        acao: 'loja.ativada',
        alvo: `loja:${id}`,
        dados: { status_anterior: atual.status, status_novo: 'ativa', evento_id: eventoId },
      });
      return paraLojaResposta(ativada);
    });
  }

  /** Busca por nome, subdomínio ou documento. A consulta fica auditada, sem o termo buscado. */
  listar(consulta: ListarLojasConsulta): Promise<ListaLojasResposta> {
    const { busca, pagina, porPagina } = consulta;
    const digitos = busca?.replace(/\D/g, '') ?? '';
    const porDocumento = busca !== undefined && (digitos.length === 11 || digitos.length === 14);

    let filtro: SQL | undefined;
    if (porDocumento) {
      filtro = eq(tenants.documento, digitos);
    } else if (busca) {
      const termo = `%${escaparLike(busca)}%`;
      filtro = or(ilike(tenants.nome, termo), ilike(tenants.subdominio, termo));
    }

    return this.banco.transacaoGlobal(async (tx) => {
      const [{ total } = { total: 0 }] = await tx
        .select({ total: count() })
        .from(tenants)
        .where(filtro);
      const linhas = await tx
        .select()
        .from(tenants)
        .where(filtro)
        .orderBy(desc(tenants.createdAt), tenants.id)
        .limit(porPagina)
        .offset((pagina - 1) * porPagina);
      await registrarAuditoriaPlataforma(tx, this.autor(), {
        acao: 'lojas.listadas',
        dados: {
          busca_tipo: porDocumento ? 'documento' : busca ? 'texto' : null,
          total,
          pagina,
        },
      });
      return { itens: linhas.map(paraLojaResposta), total, pagina, porPagina };
    });
  }

  /** Detalhe (documento mascarado): o acesso fica auditado. */
  async detalhar(id: string): Promise<LojaResposta> {
    const loja = await this.banco.transacaoGlobal(async (tx) => {
      const [linha] = await tx.select().from(tenants).where(eq(tenants.id, id));
      await registrarAuditoriaPlataforma(tx, this.autor(), {
        acao: 'loja.consultada',
        alvo: `loja:${id}`,
        dados: { total: linha ? 1 : 0 },
      });
      return linha;
    });
    if (!loja) throw new NotFoundException();
    return paraLojaResposta(loja);
  }

  /**
   * Documento completo (permissão lojas.documento.ler). Toda consulta fica auditada, inclusive a
   * de loja inexistente; o documento nunca entra nos dados da auditoria.
   */
  async revelarDocumento(id: string): Promise<DocumentoLojaResposta> {
    const linha = await this.banco.transacaoGlobal(async (tx) => {
      const [encontrada] = await tx
        .select({ documento: tenants.documento })
        .from(tenants)
        .where(eq(tenants.id, id));
      await registrarAuditoriaPlataforma(tx, this.autor(), {
        acao: 'loja.documento_revelado',
        alvo: `loja:${id}`,
        dados: { total: encontrada ? 1 : 0 },
      });
      return encontrada;
    });
    if (!linha) throw new NotFoundException();
    return { documento: linha.documento };
  }
}
