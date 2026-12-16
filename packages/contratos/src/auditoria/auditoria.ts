import { z } from 'zod';

/** Quem fez a ação. A equipe aparece ao lojista só como "equipe de suporte", sem nome ou id. */
export const autorAuditoriaSchema = z.enum(['lojista', 'equipe_suporte', 'sistema']);
export type AutorAuditoria = z.infer<typeof autorAuditoriaSchema>;

/** Registro do histórico da loja (GET /painel/auditoria). `dados` nunca traz dado pessoal. */
export const registroAuditoriaRespostaSchema = z.object({
  id: z.uuid(),
  acao: z.string(),
  alvo: z.string().nullable(),
  autor: autorAuditoriaSchema,
  /** Só quando o autor é um usuário da própria loja. */
  autorId: z.uuid().nullable(),
  dados: z.record(z.string(), z.unknown()),
  criadoEm: z.iso.datetime(),
});
export type RegistroAuditoriaResposta = z.infer<typeof registroAuditoriaRespostaSchema>;

export const listaAuditoriaRespostaSchema = z.object({
  itens: z.array(registroAuditoriaRespostaSchema),
});
export type ListaAuditoriaResposta = z.infer<typeof listaAuditoriaRespostaSchema>;
