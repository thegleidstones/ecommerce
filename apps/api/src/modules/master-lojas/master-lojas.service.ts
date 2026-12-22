import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  CadastrarLojaEntrada,
  ConviteResposta,
  DocumentoLojaResposta,
  ListaLojasResposta,
  ListarLojasConsulta,
  LojaCadastradaResposta,
  LojaResposta,
} from '@ecommerce/contratos';
import { and, count, desc, eq, ilike, isNull, ne, or, type SQL } from 'drizzle-orm';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import {
  autorDoContexto,
  registrarAuditoriaLoja,
  registrarAuditoriaPlataforma,
} from '../../infra/auditoria/auditoria.js';
import { hashDoToken, tokenDoConvite } from '../../infra/auth/token-link.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import {
  convitesLojista,
  credenciaisLojista,
  membrosLoja,
  outboxEventos,
  tenants,
  usuariosLojista,
} from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { BancoPlataforma } from '../../infra/plataforma/banco-plataforma.service.js';
import { ResolucaoLojaService } from '../vitrine/resolucao-loja.service.js';
import { escaparLike, paraLojaResposta } from './master-lojas.mapeamento.js';

const VALIDADE_CONVITE_MS = 72 * 3600_000;

type TransacaoPlataforma = Parameters<Parameters<BancoPlataforma['transacaoNaLoja']>[1]>[0];

@Injectable()
export class MasterLojasService {
  private readonly chaveSegredos: string;

  constructor(
    private readonly banco: BancoPlataforma,
    private readonly contexto: ContextoRequisicao,
    private readonly resolucaoVitrine: ResolucaoLojaService,
    @Inject(CONFIGURACAO) configuracao: Configuracao,
  ) {
    if (!configuracao.CHAVE_SEGREDOS) throw new Error('CHAVE_SEGREDOS não configurada.');
    this.chaveSegredos = configuracao.CHAVE_SEGREDOS;
  }

  private autor() {
    return autorDoContexto(this.contexto.atual());
  }

  /**
   * Cadastra a loja como "pendente", com o dono. Dono sem login ganha um convite; dono que já tem
   * login (outra loja) só ganha o vínculo: o convite nunca serve para trocar uma senha existente.
   * O histórico fica na própria loja (auditoria_loja), sem e-mail.
   */
  async cadastrar(entrada: CadastrarLojaEntrada): Promise<LojaCadastradaResposta> {
    const id = randomUUID();
    const { dono, ...dadosLoja } = entrada;
    try {
      return await this.banco.transacaoNaLoja(id, async (tx) => {
        const [loja] = await tx
          .insert(tenants)
          .values({ id, ...dadosLoja })
          .returning();
        const [existente] = await tx
          .select({ id: usuariosLojista.id })
          .from(usuariosLojista)
          .where(eq(usuariosLojista.email, dono.email));
        // Usuário que existe mas ainda não tem senha tem um convite pendente em outra loja: um
        // convite desta loja daria acesso também àquela. Ele precisa definir a senha antes.
        if (existente && !(await this.temSenha(tx, existente.id))) this.recusarPendente();
        const usuarioId =
          existente?.id ??
          (await tx.insert(usuariosLojista).values(dono).returning({ id: usuariosLojista.id }))[0]!
            .id;
        await tx.insert(membrosLoja).values({ tenantId: id, usuarioId, papel: 'dono' });
        await registrarAuditoriaLoja(tx, this.autor(), id, {
          acao: 'loja.cadastrada',
          alvo: `loja:${id}`,
          dados: { campos: ['nome', 'subdominio', 'documento', 'dono'], status_novo: 'pendente' },
        });
        // Usuário novo recebe o convite; quem já tinha login só ganha o vínculo.
        const convite = existente ? null : await this.emitirConvite(tx, id, usuarioId);
        return { ...paraLojaResposta(loja!), convite };
      });
    } catch (erro) {
      if (violouUnicidade(erro, 'tenants_subdominio_key')) {
        throw new ConflictException('Este subdomínio já está em uso.');
      }
      throw erro;
    }
  }

  /** Novo convite para o dono que ainda não definiu a senha. O convite aberto anterior deixa de valer. */
  async novoConvite(id: string): Promise<ConviteResposta> {
    try {
      return await this.emitirNovoConvite(id);
    } catch (erro) {
      // Duas chamadas ao mesmo tempo: só uma cria o convite aberto.
      if (violouUnicidade(erro, 'convites_lojista_aberto_key')) {
        throw new ConflictException('Outro convite acabou de ser gerado. Tente de novo.');
      }
      throw erro;
    }
  }

  private recusarPendente(): never {
    throw new ConflictException(
      'Este e-mail tem um convite pendente em outra loja. O dono precisa definir a senha antes de ser vinculado a uma nova loja.',
    );
  }

  private emitirNovoConvite(id: string): Promise<ConviteResposta> {
    return this.banco.transacaoNaLoja(id, async (tx) => {
      const [dono] = await tx
        .select({ usuarioId: membrosLoja.usuarioId })
        .from(membrosLoja)
        .where(and(eq(membrosLoja.tenantId, id), eq(membrosLoja.papel, 'dono')))
        .orderBy(membrosLoja.createdAt)
        .limit(1);
      if (!dono) throw new NotFoundException();
      if (await this.temSenha(tx, dono.usuarioId)) {
        throw new ConflictException('O dono já definiu a senha.');
      }
      return this.emitirConvite(tx, id, dono.usuarioId);
    });
  }

  private async temSenha(tx: TransacaoPlataforma, usuarioId: string): Promise<boolean> {
    const linhas = await tx
      .select({ usuarioId: credenciaisLojista.usuarioId })
      .from(credenciaisLojista)
      .where(eq(credenciaisLojista.usuarioId, usuarioId));
    return linhas.length > 0;
  }

  /**
   * Convite de uso único, válido por 72 h. Só o hash do token vai para o banco; o link sai só por
   * e-mail, montado no worker a partir do evento, que leva só o id. Revoga o convite aberto anterior
   * do mesmo dono na loja.
   */
  private async emitirConvite(
    tx: TransacaoPlataforma,
    tenantId: string,
    usuarioId: string,
  ): Promise<ConviteResposta> {
    const agora = new Date();
    await tx
      .update(convitesLojista)
      .set({ revogadoEm: agora })
      .where(
        and(
          eq(convitesLojista.tenantId, tenantId),
          eq(convitesLojista.usuarioId, usuarioId),
          isNull(convitesLojista.usadoEm),
          isNull(convitesLojista.revogadoEm),
        ),
      );
    const id = randomUUID();
    const expiraEm = new Date(agora.getTime() + VALIDADE_CONVITE_MS);
    await tx.insert(convitesLojista).values({
      id,
      tenantId,
      usuarioId,
      tokenHash: hashDoToken(tokenDoConvite(this.chaveSegredos, id)),
      expiraEm,
      criadoPor: this.autor().atorId,
    });
    await tx.insert(outboxEventos).values({
      tenantId,
      tipo: 'convite.criado',
      agregadoId: id,
      dados: { conviteId: id },
      chaveIdempotencia: `convite.criado:${id}`,
    });
    await registrarAuditoriaLoja(tx, this.autor(), tenantId, {
      acao: 'convite.criado',
      alvo: `convite:${id}`,
    });
    return { expiraEm: expiraEm.toISOString() };
  }

  /**
   * Ativa a loja. Idempotente: a linha é travada (FOR UPDATE) e só uma ativação muda o estado e grava
   * o evento loja.ativada no outbox, na mesma transação. Chamar de novo devolve a loja sem novo evento.
   * Depois do commit, limpa o cache endereço → loja da vitrine (a loja aparece na hora).
   */
  async ativar(id: string): Promise<LojaResposta> {
    const loja = await this.ativarNoBanco(id);
    await this.resolucaoVitrine.invalidar(loja.subdominio);
    return loja;
  }

  private ativarNoBanco(id: string): Promise<LojaResposta> {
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
