import { z } from 'zod';
import { listaPaginadaSchema, paginacaoConsultaSchema } from '../catalogo/comum.js';
import { estadoEnvioSchema } from '../envios/envios.js';

/** Quem fez a ação. A equipe aparece ao lojista só como "equipe de suporte", sem nome ou id. */
export const autorAuditoriaSchema = z.enum(['lojista', 'equipe_suporte', 'sistema']);
export type AutorAuditoria = z.infer<typeof autorAuditoriaSchema>;

/**
 * O que a API grava no histórico da loja. Ação nova entra aqui, e o painel precisa de um texto para
 * ela. Na resposta, `acao` é `string`: registros antigos continuam legíveis.
 */
export const ACOES_HISTORICO_LOJA = [
  'acesso_assistido.iniciado',
  'acesso_assistido.alteracao',
  'acesso_assistido.encerrado',
  'aparencia.imagem_enviada',
  'aparencia.imagem_trocada',
  'aparencia.imagem_excluida',
  'convite.criado',
  ...estadoEnvioSchema.options.map((estado) => `envio.${estado}` as const),
  'envio.cancelamento_recusado',
  'envio.etiqueta_cancelada',
  'frete.dados_alterados',
  'integracao.ativada',
  'integracao.conectada',
  'integracao.desativada',
  'integracao.desconectada',
  'integracao.metodos_alterados',
  'integracao.renovacao_recusada',
  'integracao.renovada',
  'integracao.testada',
  'integracao.teste_solicitado',
  'loja.ativada',
  'loja.cadastrada',
  'loja.contato_alterado',
  'loja.reativada',
  'loja.suspensa',
  'pagamento.contestacao_encerrada',
  'pagamento.contestado',
  'pagamento.estornado',
  'pagamento.estornado_fora',
  'pagamento.estorno_falhou',
  'pagamento.estorno_solicitado',
  'pedido.cancelado',
  'produto.arquivado',
  'tema.publicado',
  'tema.rascunho_salvo',
  'tema.versao_restaurada',
] as const;
export type AcaoHistoricoLoja = (typeof ACOES_HISTORICO_LOJA)[number];

/** GET /painel/auditoria */
export const listarAuditoriaConsultaSchema = paginacaoConsultaSchema.extend({
  autor: autorAuditoriaSchema.optional(),
});
export type ListarAuditoriaConsulta = z.infer<typeof listarAuditoriaConsultaSchema>;

/** Registro do histórico da loja (GET /painel/auditoria). `dados` nunca traz dado pessoal. */
export const registroAuditoriaRespostaSchema = z.object({
  id: z.uuid(),
  acao: z.string(),
  alvo: z.string().nullable(),
  autor: autorAuditoriaSchema,
  /** Só quando o autor é um usuário da própria loja. */
  autorId: z.uuid().nullable(),
  /** Nome da pessoa da loja; `null` para a equipe, o sistema e quem não está mais na loja. */
  autorNome: z.string().nullable(),
  dados: z.record(z.string(), z.unknown()),
  criadoEm: z.iso.datetime(),
});
export type RegistroAuditoriaResposta = z.infer<typeof registroAuditoriaRespostaSchema>;

export const listaAuditoriaRespostaSchema = listaPaginadaSchema(registroAuditoriaRespostaSchema);
export type ListaAuditoriaResposta = z.infer<typeof listaAuditoriaRespostaSchema>;
