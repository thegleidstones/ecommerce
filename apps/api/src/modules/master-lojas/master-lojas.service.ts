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
  MotivoSuspensao,
} from '@ecommerce/contratos';
import { and, count, desc, eq, ilike, isNull, or, type SQL } from 'drizzle-orm';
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
import { EVENTO_LOJA_REATIVADA, EVENTO_LOJA_SUSPENSA } from './eventos-loja.js';
import { escaparLike, type LinhaLoja, paraLojaResposta } from './master-lojas.mapeamento.js';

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
   * A suspensa é recusada: reativar tem rota, permissão e evento próprios.
   */
  async ativar(id: string): Promise<LojaResposta> {
    return this.limparCache(await this.ativarNoBanco(id));
  }

  /**
   * Suspende uma loja ativa: a vitrine e o painel do lojista fecham. Pedidos, webhooks, estornos e
   * conciliação seguem, porque o dinheiro já entrou e a suspensão é reversível (decisão 0011).
   * Repetir devolve a loja como está, sem novo evento nem troca do motivo.
   */
  async suspender(id: string, motivo: MotivoSuspensao): Promise<LojaResposta> {
    const loja = await this.banco.transacaoNaLoja(id, async (tx) => {
      const atual = await this.travar(tx, id);
      if (atual.status === 'suspensa') return paraLojaResposta(atual);
      if (atual.status !== 'ativa') {
        throw new ConflictException('Só dá para suspender uma loja ativa.');
      }
      const suspensaEm = new Date();
      const [suspensa] = await tx
        .update(tenants)
        .set({ status: 'suspensa', suspensaEm, motivoSuspensao: motivo })
        .where(eq(tenants.id, id))
        .returning();
      await this.registrarMudanca(tx, atual, suspensa!, EVENTO_LOJA_SUSPENSA, suspensaEm, motivo);
      return paraLojaResposta(suspensa!);
    });
    return this.limparCache(loja);
  }

  /** Reativa uma loja suspensa. `ativadaEm` continua sendo a data da ativação. Repetir não muda nada. */
  async reativar(id: string): Promise<LojaResposta> {
    const loja = await this.banco.transacaoNaLoja(id, async (tx) => {
      const atual = await this.travar(tx, id);
      if (atual.status === 'ativa') return paraLojaResposta(atual);
      if (atual.status !== 'suspensa') {
        throw new ConflictException('Só dá para reativar uma loja suspensa.');
      }
      const [reativada] = await tx
        .update(tenants)
        .set({ status: 'ativa', suspensaEm: null, motivoSuspensao: null })
        .where(eq(tenants.id, id))
        .returning();
      await this.registrarMudanca(tx, atual, reativada!, EVENTO_LOJA_REATIVADA, atual.suspensaEm!);
      return paraLojaResposta(reativada!);
    });
    return this.limparCache(loja);
  }

  /** Depois do commit: a vitrine abre ou fecha na hora. */
  private async limparCache(loja: LojaResposta): Promise<LojaResposta> {
    await this.resolucaoVitrine.invalidar(loja.subdominio, loja.id);
    return loja;
  }

  private async travar(tx: TransacaoPlataforma, id: string): Promise<LinhaLoja> {
    const [loja] = await tx.select().from(tenants).where(eq(tenants.id, id)).for('update');
    if (!loja) throw new NotFoundException();
    return loja;
  }

  /**
   * Evento e auditoria da suspensão ou da reativação, na transação da mudança. O motivo vai só para
   * a auditoria da plataforma: o lojista lê a da loja inteira (GET /painel/auditoria).
   * `suspensaEm` identifica a suspensão: cada uma gera no máximo um evento de cada tipo.
   */
  private async registrarMudanca(
    tx: TransacaoPlataforma,
    anterior: LinhaLoja,
    nova: LinhaLoja,
    acao: typeof EVENTO_LOJA_SUSPENSA | typeof EVENTO_LOJA_REATIVADA,
    suspensaEm: Date,
    motivo?: MotivoSuspensao,
  ): Promise<void> {
    const { id } = nova;
    const eventoId = randomUUID();
    await tx.insert(outboxEventos).values({
      id: eventoId,
      tenantId: id,
      tipo: acao,
      agregadoId: id,
      dados: { tenantId: id },
      chaveIdempotencia: `${acao}:${id}:${suspensaEm.toISOString()}`,
    });
    const alvo = `loja:${id}`;
    const dados = {
      status_anterior: anterior.status,
      status_novo: nova.status,
      evento_id: eventoId,
    };
    await registrarAuditoriaLoja(tx, this.autor(), id, { acao, alvo, dados });
    await registrarAuditoriaPlataforma(tx, this.autor(), {
      acao,
      alvo,
      dados: motivo ? { ...dados, motivo } : dados,
    });
  }

  private ativarNoBanco(id: string): Promise<LojaResposta> {
    return this.banco.transacaoNaLoja(id, async (tx) => {
      const atual = await this.travar(tx, id);
      if (atual.status === 'ativa') return paraLojaResposta(atual);
      if (atual.status === 'suspensa') {
        throw new ConflictException('A loja está suspensa. Use a reativação.');
      }

      const [ativada] = await tx
        .update(tenants)
        .set({ status: 'ativa', ativadaEm: new Date() })
        .where(eq(tenants.id, id))
        .returning();

      const eventoId = randomUUID();
      await tx.insert(outboxEventos).values({
        id: eventoId,
        tenantId: id,
        tipo: 'loja.ativada',
        agregadoId: id,
        dados: { tenantId: id, ativadaEm: ativada!.ativadaEm!.toISOString() },
        chaveIdempotencia: `loja.ativada:${id}:${ativada!.ativadaEm!.toISOString()}`,
      });
      await registrarAuditoriaLoja(tx, this.autor(), id, {
        acao: 'loja.ativada',
        alvo: `loja:${id}`,
        dados: { status_anterior: atual.status, status_novo: 'ativa', evento_id: eventoId },
      });
      return paraLojaResposta(ativada!);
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
