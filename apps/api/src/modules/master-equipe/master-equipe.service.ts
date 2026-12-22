import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  AcessoPessoa,
  CriarPessoaEntrada,
  GerarLinkEntrada,
  ListaEquipeResposta,
  MudarPapelEntrada,
  PessoaComLinkResposta,
  PessoaEquipe,
} from '@ecommerce/contratos';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import {
  autorDoContexto,
  type DadosAuditoria,
  registrarAuditoriaPlataforma,
} from '../../infra/auditoria/auditoria.js';
import { SessoesService } from '../../infra/auth/sessoes.service.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import {
  credenciaisEquipe,
  linksAcessoEquipe,
  usuariosEquipe,
} from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import {
  gerarLinkAcesso,
  linkAberto,
  reiniciarSegundoFator,
  revogarLinksAbertos,
  travarPessoa,
} from '../../infra/plataforma/acesso-equipe.js';
import {
  BancoPlataforma,
  type TransacaoPlataforma,
} from '../../infra/plataforma/banco-plataforma.service.js';
import { SegundoFatorService } from '../master-auth/segundo-fator.service.js';

type LinhaPessoa = typeof usuariosEquipe.$inferSelect;

/**
 * Pessoas da equipe. Ninguém altera a si mesmo, e toda mudança trava antes os administradores ativos
 * e confere de novo quem age: dois que se desativem ao mesmo tempo deixam sempre um.
 */
@Injectable()
export class MasterEquipeService {
  constructor(
    private readonly banco: BancoPlataforma,
    private readonly contexto: ContextoRequisicao,
    private readonly sessoes: SessoesService,
    private readonly segundoFator: SegundoFatorService,
  ) {}

  listar(): Promise<ListaEquipeResposta> {
    return this.banco.transacaoGlobal(async (tx) => ({ itens: await this.consultar(tx) }));
  }

  async criar(entrada: CriarPessoaEntrada): Promise<PessoaComLinkResposta> {
    const { codigo, ...dados } = entrada;
    try {
      return await this.comoAdministrador(codigo, async (tx) => {
        const [criada] = await tx.insert(usuariosEquipe).values(dados).returning();
        const { id } = criada!;
        await this.auditar(tx, 'equipe.criada', id, { papel: dados.papel });
        return this.comLink(tx, id);
      });
    } catch (erro) {
      if (violouUnicidade(erro, 'usuarios_equipe_email_key')) {
        throw new ConflictException('Este e-mail já é de alguém da equipe.');
      }
      throw erro;
    }
  }

  /** Vale na próxima requisição da pessoa: o guard lê o papel no banco. */
  mudarPapel(id: string, { papel, codigo }: MudarPapelEntrada): Promise<PessoaEquipe> {
    return this.alterar(id, codigo, async (tx, atual) => {
      if (atual.papel !== papel) {
        await tx.update(usuariosEquipe).set({ papel }).where(eq(usuariosEquipe.id, id));
        await this.auditar(tx, 'equipe.papel_alterado', id, {
          papel_anterior: atual.papel,
          papel,
        });
      }
      return this.umaPessoa(tx, id);
    });
  }

  async desativar(id: string, codigo: string): Promise<PessoaEquipe> {
    const pessoa = await this.alterar(id, codigo, async (tx, atual) => {
      if (atual.ativo) {
        await tx.update(usuariosEquipe).set({ ativo: false }).where(eq(usuariosEquipe.id, id));
        await revogarLinksAbertos(tx, id);
        await this.auditar(tx, 'equipe.desativada', id);
      }
      return this.umaPessoa(tx, id);
    });
    // Também na repetição: refaz uma revogação que tenha falhado depois do commit.
    await this.sessoes.revogarTodas('equipe', id);
    return pessoa;
  }

  async reativar(id: string, codigo: string): Promise<PessoaEquipe> {
    let mudou = false;
    const pessoa = await this.alterar(id, codigo, async (tx, atual) => {
      if (!atual.ativo) {
        await tx.update(usuariosEquipe).set({ ativo: true }).where(eq(usuariosEquipe.id, id));
        await this.auditar(tx, 'equipe.reativada', id);
        mudou = true;
      }
      return this.umaPessoa(tx, id);
    });
    // Se a revogação da desativação falhou, a sessão de antes não pode voltar a valer.
    if (mudou) await this.sessoes.revogarTodas('equipe', id);
    return pessoa;
  }

  async gerarLink(
    id: string,
    { codigo, refazerSegundoFator }: GerarLinkEntrada,
  ): Promise<PessoaComLinkResposta> {
    const resposta = await this.alterar(id, codigo, async (tx, atual) => {
      if (!atual.ativo) throw new ConflictException('Reative a pessoa antes de gerar o link.');
      if (refazerSegundoFator) await reiniciarSegundoFator(tx, this.autor(), id);
      return this.comLink(tx, id);
    });
    if (refazerSegundoFator) await this.sessoes.revogarTodas('equipe', id);
    return resposta;
  }

  // ------------------------------------------------------------------ apoio

  private autor() {
    return autorDoContexto(this.contexto.atual());
  }

  private async auditar(
    tx: TransacaoPlataforma,
    acao: string,
    id: string,
    dados: DadosAuditoria = {},
  ): Promise<void> {
    await registrarAuditoriaPlataforma(tx, this.autor(), { acao, alvo: `equipe:${id}`, dados });
  }

  /** Mudança numa pessoa que já existe, com ela travada. */
  private async alterar<T>(
    id: string,
    codigo: string,
    fn: (tx: TransacaoPlataforma, atual: LinhaPessoa) => Promise<T>,
  ): Promise<T> {
    const { atorId } = this.autor();
    const recusarProprio = (alvo: string) => {
      if (alvo === atorId) {
        throw new ConflictException('Você não pode alterar o próprio acesso.');
      }
    };
    recusarProprio(id);
    return this.comoAdministrador(codigo, async (tx) => {
      const atual = await travarPessoa(tx, id);
      if (!atual) throw new NotFoundException();
      // De novo, com o id do banco: a garantia não depende de como o do caminho foi escrito.
      recusarProprio(atual.id);
      return fn(tx, atual);
    });
  }

  /** Confere o código e, na transação, que quem age ainda é administrador ativo. */
  private async comoAdministrador<T>(
    codigo: string,
    fn: (tx: TransacaoPlataforma) => Promise<T>,
  ): Promise<T> {
    const { atorId, requestId, ip } = this.autor();
    if (!atorId) throw new ForbiddenException();
    await this.segundoFator.confirmar(atorId, codigo, { requestId, ip });
    return this.banco.transacaoGlobal(async (tx) => {
      const administradores = await tx
        .select({ id: usuariosEquipe.id })
        .from(usuariosEquipe)
        .where(and(eq(usuariosEquipe.papel, 'administrador'), eq(usuariosEquipe.ativo, true)))
        .orderBy(asc(usuariosEquipe.id))
        .for('no key update');
      if (!administradores.some((administrador) => administrador.id === atorId)) {
        throw new ForbiddenException();
      }
      return fn(tx);
    });
  }

  private async comLink(tx: TransacaoPlataforma, id: string): Promise<PessoaComLinkResposta> {
    const link = await gerarLinkAcesso(tx, this.autor(), id);
    return { pessoa: await this.umaPessoa(tx, id), link };
  }

  private async umaPessoa(tx: TransacaoPlataforma, id: string): Promise<PessoaEquipe> {
    const [pessoa] = await this.consultar(tx, id);
    if (!pessoa) throw new NotFoundException();
    return pessoa;
  }

  private async consultar(tx: TransacaoPlataforma, id?: string): Promise<PessoaEquipe[]> {
    const linhas = await tx
      .select({
        pessoa: usuariosEquipe,
        // Só o que diz a situação: nem o hash nem o segredo saem do banco.
        credencial: {
          usuarioId: credenciaisEquipe.usuarioId,
          totpAtivadoEm: credenciaisEquipe.totpAtivadoEm,
          cadastroLiberado: credenciaisEquipe.cadastro2faLiberado,
          bloqueadoEm: credenciaisEquipe.segundoFatorBloqueadoEm,
        },
        linkAbertoAte: linksAcessoEquipe.expiraEm,
      })
      .from(usuariosEquipe)
      .leftJoin(credenciaisEquipe, eq(credenciaisEquipe.usuarioId, usuariosEquipe.id))
      .leftJoin(
        linksAcessoEquipe,
        and(
          eq(linksAcessoEquipe.usuarioId, usuariosEquipe.id),
          linkAberto,
          gt(linksAcessoEquipe.expiraEm, sql`now()`),
        ),
      )
      .where(id ? eq(usuariosEquipe.id, id) : undefined)
      .orderBy(asc(usuariosEquipe.nome), asc(usuariosEquipe.id));
    return linhas.map(({ pessoa, credencial, linkAbertoAte }) => ({
      id: pessoa.id,
      nome: pessoa.nome,
      email: pessoa.email,
      papel: pessoa.papel,
      ativo: pessoa.ativo,
      acesso: situacaoDoAcesso(credencial),
      linkAbertoAte: linkAbertoAte?.toISOString() ?? null,
      criadaEm: pessoa.createdAt.toISOString(),
    }));
  }
}

function situacaoDoAcesso(
  credencial: {
    totpAtivadoEm: Date | null;
    cadastroLiberado: boolean;
    bloqueadoEm: Date | null;
  } | null,
): AcessoPessoa {
  if (credencial?.bloqueadoEm) return 'bloqueado';
  if (credencial?.totpAtivadoEm) return 'completo';
  // Sem segundo fator e com o cadastro fechado, a senha antiga não leva a lugar nenhum: falta o link.
  return credencial?.cadastroLiberado ? 'aguardando_segundo_fator' : 'aguardando_senha';
}
