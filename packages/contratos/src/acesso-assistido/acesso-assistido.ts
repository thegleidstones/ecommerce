import { z } from 'zod';
import { permissoesLojista } from '../acesso/acesso.js';
import { lojaPainelRespostaSchema } from '../lojas/lojas.js';

/**
 * Acesso assistido (etapa 7, fatia 5a; decisão 0011): alguém da equipe usa o painel de uma loja com
 * a própria sessão do Master e este cabeçalho, com o id do acesso. O id não é segredo: sozinho não
 * abre nada. Com o cabeçalho, só a sessão da equipe vale; sem ele, só a do lojista.
 */
export const CABECALHO_ACESSO_ASSISTIDO = 'x-acesso-assistido';

/** Lista fixa: um texto livre poderia trazer dado pessoal. */
export const motivoAcessoAssistidoSchema = z.enum([
  'chamado',
  'configuracao',
  'investigacao',
  'pedido_lojista',
  'outro',
]);
export type MotivoAcessoAssistido = z.infer<typeof motivoAcessoAssistidoSchema>;

/** POST /master/lojas/:id/acesso-assistido */
export const iniciarAcessoAssistidoEntradaSchema = z.object({
  motivo: motivoAcessoAssistidoSchema,
  /** Número do chamado, se houver. */
  chamado: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,30}$/, { message: 'Use até 30 letras, números ou hífen.' })
    .optional(),
});
export type IniciarAcessoAssistidoEntrada = z.infer<typeof iniciarAcessoAssistidoEntradaSchema>;

export const acessoAssistidoIniciadoSchema = z.object({
  id: z.uuid(),
  expiraEm: z.iso.datetime(),
});
export type AcessoAssistidoIniciado = z.infer<typeof acessoAssistidoIniciadoSchema>;

/** GET /painel/acesso-assistido. `acesso` é nulo para o lojista. */
export const acessoAssistidoRespostaSchema = z.object({
  acesso: z
    .object({
      id: z.uuid(),
      loja: lojaPainelRespostaSchema,
      permissoes: z.array(z.enum(permissoesLojista)),
      expiraEm: z.iso.datetime(),
      /** Quanto falta, pelo relógio do banco: o do computador da pessoa pode estar errado. */
      restanteSegundos: z.int().min(0),
    })
    .nullable(),
});
export type AcessoAssistidoResposta = z.infer<typeof acessoAssistidoRespostaSchema>;

/** 403 de qualquer rota do painel quando o acesso venceu, foi encerrado ou não vale para a loja. */
export const acessoAssistidoEncerradoSchema = z.object({
  mensagem: z.string(),
  motivo: z.literal('acesso_assistido_encerrado'),
});
export type AcessoAssistidoEncerrado = z.infer<typeof acessoAssistidoEncerradoSchema>;
