import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  AcaoEventosResposta,
  ListaEventosProblemaResposta,
  ListarEventosProblemaConsulta,
} from '@ecommerce/contratos';
import type { Job, Queue } from 'bullmq';
import { inArray, sql } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaPlataforma } from '../../infra/auditoria/auditoria.js';
import { comTempoLimite } from '../../infra/banco/publicador-outbox.js';
import { tenants } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { dadosJobEventoSchema, FILA_EVENTOS } from '../../infra/filas/filas.js';
import { BancoPlataforma } from '../../infra/plataforma/banco-plataforma.service.js';
import { motivoDoEvento } from './motivo-evento.js';

/** A transação das ações fica aberta enquanto a fila responde: não pode esperar sem fim. */
const LIMITE_FILA_MS = 5_000;
/** Com a fila lenta, a ação não começa outro evento depois deste prazo. */
const PRAZO_ACAO_MS = 10_000;

type Acao = 'evento.reenviado' | 'evento.descartado';

@Injectable()
export class MasterEventosService {
  private readonly logger = new Logger(MasterEventosService.name);

  constructor(
    private readonly banco: BancoPlataforma,
    private readonly contexto: ContextoRequisicao,
    @Inject(FILA_EVENTOS) private readonly fila: Queue,
  ) {}

  private autor() {
    return autorDoContexto(this.contexto.atual());
  }

  /** Falhas esgotadas, da mais recente para a mais antiga. A consulta fica auditada. */
  async listar({
    pagina,
    porPagina,
  }: ListarEventosProblemaConsulta): Promise<ListaEventosProblemaResposta> {
    const inicio = (pagina - 1) * porPagina;
    const [jobs, total] = await naFila(
      Promise.all([
        this.fila.getFailed(inicio, inicio + porPagina - 1) as Promise<(Job | undefined)[]>,
        this.fila.getFailedCount(),
      ]),
    );
    // Um job pode sair da lista entre a leitura dos ids e a dos dados.
    const eventos = jobs.filter((job) => job !== undefined).map((job) => ({ job, ...ler(job) }));
    const idsLojas = [...new Set(eventos.flatMap(({ lojaId }) => lojaId ?? []))];

    const nomes = await this.banco.transacaoGlobal(async (tx) => {
      const lojas = idsLojas.length
        ? await tx
            .select({ id: tenants.id, nome: tenants.nome })
            .from(tenants)
            .where(inArray(tenants.id, idsLojas))
        : [];
      await registrarAuditoriaPlataforma(tx, this.autor(), {
        acao: 'eventos.listados',
        dados: { total, pagina },
      });
      return new Map(lojas.map((loja) => [loja.id, loja.nome]));
    });

    return {
      itens: eventos.map(({ job, tipo, lojaId, valido }) => {
        const nome = lojaId ? nomes.get(lojaId) : undefined;
        return {
          id: job.id!,
          tipo,
          loja: lojaId && nome !== undefined ? { id: lojaId, nome } : null,
          motivo: motivoDoEvento(job.failedReason),
          tentativas: job.attemptsMade,
          criadoEm: new Date(job.timestamp).toISOString(),
          falhouEm: new Date(job.finishedOn ?? job.timestamp).toISOString(),
          reenviavel: valido,
        };
      }),
      total,
      pagina,
      porPagina,
    };
  }

  /**
   * Volta o evento à fila com as 8 tentativas de novo. É o mesmo job: não duplica, e os
   * consumidores são idempotentes. O malformado é ignorado, porque falharia de novo.
   */
  reenviar(ids: string[]): Promise<AcaoEventosResposta> {
    return this.agir(ids, 'evento.reenviado', async (job, valido) => {
      if (!valido) return false;
      await naFila(job.retry('failed', { resetAttemptsMade: true }));
      return true;
    });
  }

  /** Tira o evento da fila: não será mais processado. A linha continua em outbox_eventos. */
  descartar(ids: string[]): Promise<AcaoEventosResposta> {
    return this.agir(ids, 'evento.descartado', async (job) => {
      await naFila(job.remove());
      return true;
    });
  }

  /**
   * Uma ação da equipe por vez (trava global; a segunda recebe 409, sem esperar com uma das poucas
   * conexões do Master): sem ela, um descarte apagaria o evento que outra
   * pessoa acabou de reenviar, porque `remove()` não confere o estado. Só o reenvio tira um job de
   * `failed`, então a conferência vale até o fim da transação.
   *
   * Se a fila falhar ou demorar no meio, para e confirma a auditoria do que já foi feito.
   */
  private agir(
    ids: string[],
    acao: Acao,
    executar: (job: Job, valido: boolean) => Promise<boolean>,
  ): Promise<AcaoEventosResposta> {
    return this.banco.transacaoGlobal(async (tx) => {
      const { rows } = await tx.execute<{ livre: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended('master:eventos-problema', 0)) as livre`,
      );
      if (!rows[0]?.livre) {
        throw new ConflictException(
          'Outra pessoa está reenviando ou descartando eventos. Tente de novo em instantes.',
        );
      }
      const autor = this.autor();
      const prazo = Date.now() + PRAZO_ACAO_MS;
      let feitos = 0;
      let ignorados = 0;
      for (const id of ids) {
        if (Date.now() > prazo) break;
        let feito: ReturnType<typeof ler> | null;
        try {
          feito = await this.agirEmUm(id, executar);
        } catch (erro) {
          // Só o nome do erro: a mensagem pode trazer o endereço do Redis. O evento e quem agiu ficam
          // no log porque o comando ainda pode valer depois do limite, sem auditoria.
          this.logger.warn(
            {
              acao,
              evento: id,
              ator: autor.atorId,
              erro: erro instanceof Error ? erro.name : 'desconhecido',
            },
            'a fila falhou no meio da ação',
          );
          break;
        }
        if (!feito) {
          ignorados += 1;
          continue;
        }
        feitos += 1;
        // Rastro reserva: se o banco falhar adiante, a ação já valeu e a auditoria se perde.
        this.logger.log({ acao, evento: id, ator: autor.atorId }, 'ação sobre evento com problema');
        await registrarAuditoriaPlataforma(tx, autor, {
          acao,
          alvo: `evento:${id}`,
          dados: { tipo: feito.tipo, loja_id: feito.lojaId },
        });
      }
      return { feitos, ignorados, naoProcessados: ids.length - feitos - ignorados };
    });
  }

  /** O que foi lido do evento, ou null se não havia o que fazer. Lança se a fila falhar. */
  private async agirEmUm(
    id: string,
    executar: (job: Job, valido: boolean) => Promise<boolean>,
  ): Promise<ReturnType<typeof ler> | null> {
    // O estado antes do job: o id vem de fora e poderia ser o nome de outra chave da fila.
    if ((await naFila(this.fila.getJobState(id))) !== 'failed') return null;
    const job = (await naFila(this.fila.getJob(id))) as Job | undefined;
    if (!job) return null;
    const lido = ler(job);
    try {
      return (await executar(job, lido.valido)) ? lido : null;
    } catch (erro) {
      // Saiu de `failed` depois da conferência: o prazo de 30 dias venceu agora.
      if (saiuDaLista(erro)) return null;
      throw erro;
    }
  }
}

const naFila = <T>(promessa: Promise<T>): Promise<T> => comTempoLimite(promessa, LIMITE_FILA_MS);

/** Só o tipo e a loja: os dados do evento nunca saem daqui. */
function ler(job: Job): { tipo: string; lojaId: string | null; valido: boolean } {
  const dados = dadosJobEventoSchema.safeParse(job.data);
  if (dados.success) {
    return { tipo: dados.data.tipo, lojaId: dados.data.tenantId.toLowerCase(), valido: true };
  }
  const nome = dadosJobEventoSchema.shape.tipo.safeParse(job.name);
  return { tipo: nome.success ? nome.data : 'invalido', lojaId: null, valido: false };
}

/** Códigos do BullMQ: -1, o job não existe mais; -3, não está no estado esperado. */
function saiuDaLista(erro: unknown): boolean {
  const { code } = (erro ?? {}) as { code?: unknown };
  return code === -1 || code === -3;
}
