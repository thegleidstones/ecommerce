import { z } from 'zod';

/*
 * Filas BullMQ. Exceção registrada (decisão 0004) à regra "toda chave de Redis carrega a loja":
 * as chaves da fila (`<prefixo>:imagens:*`) são da plataforma, não de uma loja. A loja vai
 * obrigatoriamente nos dados de cada job (dadosJobDaLojaSchema) e o job roda em executarJobDaLoja,
 * que relê tudo sob RLS. Os dados levam só ids, nunca caminhos nem URLs.
 */

/*
 * Fila `eventos` (decisão 0006): o publicador do outbox entrega cada evento como um job com
 * jobId = id do evento (o BullMQ não duplica um job que ainda existe) e nome = tipo. Falha esgotada
 * vai para `eventos-problema`, que fica parada até a tela do Master. Mesma exceção das imagens: as
 * chaves da fila são da plataforma, e a loja vai nos dados de cada job.
 */
export const FILA_EVENTOS = Symbol('FILA_EVENTOS');
export const FILA_EVENTOS_PROBLEMA = Symbol('FILA_EVENTOS_PROBLEMA');
export const NOME_FILA_EVENTOS = 'eventos';
export const NOME_FILA_EVENTOS_PROBLEMA = 'eventos-problema';

export const dadosJobEventoSchema = z.object({
  tenantId: z.uuid(),
  eventoId: z.uuid(),
  tipo: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/),
  agregadoId: z.uuid(),
  /** Só ids e valores pequenos (gravarEventoOutbox). */
  dados: z.record(z.string(), z.unknown()),
});
export type DadosJobEvento = z.infer<typeof dadosJobEventoSchema>;

export const FILA_IMAGENS = Symbol('FILA_IMAGENS');
export const NOME_FILA_IMAGENS = 'imagens';

export const dadosJobImagemSchema = z.object({
  tenantId: z.uuid(),
  imagemId: z.uuid(),
  versao: z.int().min(1),
});
export type DadosJobImagem = z.infer<typeof dadosJobImagemSchema>;

/**
 * Mesma fila para as imagens do produto e da aparência da loja (imagens_loja, sufixo `-loja`):
 * um único consumidor com concorrência 1 (memória do sharp).
 */
export type TipoJobImagem =
  'processar' | 'expirar' | 'apagar' | 'processar-loja' | 'expirar-loja' | 'apagar-loja';

/**
 * Id determinístico (o BullMQ não aceita ":" em ids próprios). A versão entra no id: trocar a
 * imagem gera um job novo, e repetir a mesma confirmação não duplica.
 */
export function idJobImagem(tipo: TipoJobImagem, dados: DadosJobImagem): string {
  return `${tipo}_${dados.tenantId}_${dados.imagemId}_v${dados.versao}`;
}

/*
 * Fila `tarefas` (fatia 5 da 4b): tarefas agendadas do worker. Um job scheduler do BullMQ
 * (`varrer-expirados`) garante uma ocorrência por intervalo com N workers (é o lock); a varredura
 * enfileira um job por pedido ou cobrança, com a loja nos dados e id determinístico. Mesma exceção
 * das outras filas: as chaves são da plataforma, a loja vai nos dados de cada job.
 */
export const FILA_TAREFAS = Symbol('FILA_TAREFAS');
export const NOME_FILA_TAREFAS = 'tarefas';

export const TAREFA_VARRER_EXPIRADOS = 'varrer-expirados';
export const TAREFA_EXPIRAR_PEDIDO = 'expirar-pedido';
export const TAREFA_RECONSULTAR_COBRANCA = 'reconsultar-cobranca';
/** Estorno solicitado sem confirmação do provedor (etapa 5, fatia 5a): mesmos dados da cobrança. */
export const TAREFA_RECONSULTAR_ESTORNO = 'reconsultar-estorno';

export const dadosJobExpirarPedidoSchema = z.object({ tenantId: z.uuid(), pedidoId: z.uuid() });
export type DadosJobExpirarPedido = z.infer<typeof dadosJobExpirarPedidoSchema>;

export const dadosJobReconsultarCobrancaSchema = z.object({
  tenantId: z.uuid(),
  pagamentoId: z.uuid(),
});
export type DadosJobReconsultarCobranca = z.infer<typeof dadosJobReconsultarCobrancaSchema>;

/*
 * Fila `conciliacao` (etapa 5, fatia 6a): conciliação diária com os provedores de pagamento. Fila
 * própria (e não a `tarefas`) para não depender da expiração estar ligada nem dividir o consumidor.
 * Um job scheduler (`varrer-conciliacao`, cron no fuso de São Paulo) é o lock com N workers; a
 * varredura enfileira um job por loja e provedor (`conciliar-loja`), com a loja nos dados e id
 * determinístico por dia. Mesma exceção das outras filas: as chaves são da plataforma.
 */
export const FILA_CONCILIACAO = Symbol('FILA_CONCILIACAO');
export const NOME_FILA_CONCILIACAO = 'conciliacao';

export const TAREFA_VARRER_CONCILIACAO = 'varrer-conciliacao';
export const TAREFA_CONCILIAR_LOJA = 'conciliar-loja';

export const dadosJobConciliarLojaSchema = z.object({
  tenantId: z.uuid(),
  provedor: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
});
export type DadosJobConciliarLoja = z.infer<typeof dadosJobConciliarLojaSchema>;

/*
 * Fila `renovacao-frete` (etapa 5, fatia 8a): renovação diária dos tokens de frete, no padrão da
 * conciliação (scheduler com cron e um job por integração). Mesma exceção das outras filas.
 */
export const FILA_RENOVACAO_FRETE = Symbol('FILA_RENOVACAO_FRETE');
export const NOME_FILA_RENOVACAO_FRETE = 'renovacao-frete';

export const TAREFA_VARRER_RENOVACAO = 'varrer-renovacao';
export const TAREFA_RENOVAR_INTEGRACAO = 'renovar-integracao';
/**
 * Etiqueta (etapa 5, fatia 8d): mesma fila, outro scheduler (`every`). A varredura enfileira um job
 * por envio em compra ou cancelamento sem conclusão há 15 min.
 */
export const TAREFA_VARRER_ENVIOS = 'varrer-envios';
export const TAREFA_RECONSULTAR_ENVIO = 'reconsultar-envio';
/** Rastreio (fatia 8e): mesma fila, outro scheduler; um job por envio em trânsito, uma vez por dia. */
export const TAREFA_VARRER_RASTREIO = 'varrer-rastreio';
export const TAREFA_RASTREAR_ENVIO = 'rastrear-envio';

export const dadosJobReconsultarEnvioSchema = z.object({ tenantId: z.uuid(), envioId: z.uuid() });

export const dadosJobRenovarIntegracaoSchema = z.object({
  tenantId: z.uuid(),
  integracaoId: z.uuid(),
});
export type DadosJobRenovarIntegracao = z.infer<typeof dadosJobRenovarIntegracaoSchema>;

/*
 * Fila `emails` (etapa 6; decisão 0010): e-mails do pedido ao comprador, convite do dono,
 * senha do lojista e avisos ao lojista. Fila própria: o provedor de e-mail lento ou fora do ar não atrasa os eventos (pagamento, frete). O consumidor do
 * outbox só enfileira. Mesma exceção das outras filas: as chaves são da plataforma, a loja vai nos
 * dados. Só ids: o endereço é relido no envio, nunca passa pelo Redis.
 */
export const FILA_EMAILS = Symbol('FILA_EMAILS');
export const NOME_FILA_EMAILS = 'emails';

export const TAREFA_ENVIAR_EMAIL_PEDIDO = 'enviar-email-pedido';

export const tipoEmailPedidoSchema = z.enum([
  'pedido_recebido',
  'pedido_pago',
  'pedido_expirado',
  'pedido_enviado',
  'pedido_entregue',
  'pedido_cancelado',
]);
export type TipoEmailPedido = z.infer<typeof tipoEmailPedidoSchema>;

export const dadosJobEmailPedidoSchema = z.object({
  tenantId: z.uuid(),
  pedidoId: z.uuid(),
  tipo: tipoEmailPedidoSchema,
});
export type DadosJobEmailPedido = z.infer<typeof dadosJobEmailPedidoSchema>;

/** Id determinístico: o evento repetido não gera outro job enquanto o primeiro existir. */
export function idJobEmailPedido({ tipo, tenantId, pedidoId }: DadosJobEmailPedido): string {
  return `${tipo}_${tenantId}_${pedidoId}`;
}

/** Convite do dono (fatia 3a): só ids; o worker deriva o token e lê o endereço na hora do envio. */
export const TAREFA_ENVIAR_EMAIL_CONVITE = 'enviar-email-convite';

export const dadosJobEmailConviteSchema = z.object({ tenantId: z.uuid(), conviteId: z.uuid() });
export type DadosJobEmailConvite = z.infer<typeof dadosJobEmailConviteSchema>;

export function idJobEmailConvite({ tenantId, conviteId }: DadosJobEmailConvite): string {
  return `convite_${tenantId}_${conviteId}`;
}

/** Link para redefinir a senha (fatia 3b): mesmas regras do convite. */
export const TAREFA_ENVIAR_EMAIL_REDEFINICAO = 'enviar-email-redefinicao';

export const dadosJobEmailRedefinicaoSchema = z.object({
  tenantId: z.uuid(),
  redefinicaoId: z.uuid(),
});
export type DadosJobEmailRedefinicao = z.infer<typeof dadosJobEmailRedefinicaoSchema>;

export function idJobEmailRedefinicao({
  tenantId,
  redefinicaoId,
}: DadosJobEmailRedefinicao): string {
  return `redefinicao_${tenantId}_${redefinicaoId}`;
}

/** Aviso de senha alterada (fatia 3b): um por troca, por isso o id do evento. */
export const TAREFA_ENVIAR_EMAIL_SENHA_ALTERADA = 'enviar-email-senha-alterada';

export const dadosJobEmailSenhaAlteradaSchema = z.object({
  tenantId: z.uuid(),
  usuarioId: z.uuid(),
  eventoId: z.uuid(),
});
export type DadosJobEmailSenhaAlterada = z.infer<typeof dadosJobEmailSenhaAlteradaSchema>;

export function idJobEmailSenhaAlterada({
  tenantId,
  eventoId,
}: DadosJobEmailSenhaAlterada): string {
  return `senha-alterada_${tenantId}_${eventoId}`;
}

/** Avisos da loja ao dono e ao gerente (fatia 4a): um job por pessoa e evento. */
export const TAREFA_ENVIAR_EMAIL_AVISO = 'enviar-email-aviso';

export const tipoAvisoLojistaSchema = z.enum([
  'pedido_pago',
  'pagamento_divergente',
  'contestacao_aberta',
  'contestacao_encerrada',
  'estornado_fora',
  'estorno_falhou',
  'etiqueta_falhou',
  'nao_entregue',
  'frete_desconectado',
  'loja_suspensa',
  'loja_reativada',
]);
export type TipoAvisoLojista = z.infer<typeof tipoAvisoLojistaSchema>;

export const dadosJobEmailAvisoSchema = z.object({
  tenantId: z.uuid(),
  eventoId: z.uuid(),
  usuarioId: z.uuid(),
  aviso: tipoAvisoLojistaSchema,
  /** O agregado do evento: o pedido, o pagamento, o envio, a integração ou a loja, conforme o aviso. */
  alvoId: z.uuid(),
});
export type DadosJobEmailAviso = z.infer<typeof dadosJobEmailAvisoSchema>;

export function idJobEmailAviso({
  tenantId,
  eventoId,
  usuarioId,
}: Pick<DadosJobEmailAviso, 'tenantId' | 'eventoId' | 'usuarioId'>): string {
  return `aviso_${tenantId}_${eventoId}_${usuarioId}`;
}
