import { z } from 'zod';

/**
 * Subdomínios que nenhuma loja pode usar (seção 7 da arquitetura e nomes de serviço comuns).
 * A lista vale para o cadastro pelo Master e para o self-checkout.
 */
export const SUBDOMINIOS_RESERVADOS: readonly string[] = [
  'www',
  'api',
  'painel',
  'master',
  'admin',
  'mail',
  'status',
  'docs',
  'app',
  'ajuda',
  'suporte',
  'blog',
  'cdn',
  'static',
  'assets',
  'loja',
  'lojas',
  'checkout',
  'pagamento',
  'conta',
  'login',
  'cadastro',
  'assinar',
  'smtp',
  'imap',
  'pop',
  'ftp',
  'ns1',
  'ns2',
  'dev',
  'staging',
  'teste',
  'test',
  'demo',
];

/** Letras minúsculas, números e hífen (sem hífen nas pontas), de 3 a 40 caracteres. */
export const subdominioSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, {
    message: 'Use de 3 a 40 letras minúsculas, números ou hífen, sem hífen no início ou no fim.',
  })
  .refine((valor) => !valor.includes('--'), { message: 'Não use dois hífens seguidos.' })
  .refine((valor) => !SUBDOMINIOS_RESERVADOS.includes(valor), {
    message: 'Este endereço é reservado.',
  });

function soDigitos(valor: string): string {
  return valor.replace(/\D/g, '');
}

function cpfValido(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digito = (tamanho: number) => {
    let soma = 0;
    for (let i = 0; i < tamanho; i++) soma += Number(cpf[i]) * (tamanho + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return digito(9) === Number(cpf[9]) && digito(10) === Number(cpf[10]);
}

function cnpjValido(cnpj: string): boolean {
  if (!/^\d{14}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const digito = (tamanho: number) => {
    const pesos =
      tamanho === 12
        ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
        : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const soma = pesos.reduce((total, peso, i) => total + Number(cnpj[i]) * peso, 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return digito(12) === Number(cnpj[12]) && digito(13) === Number(cnpj[13]);
}

/** CPF ou CNPJ, com ou sem pontuação. Sai só com os dígitos. */
export const documentoSchema = z
  .string()
  .transform(soDigitos)
  .refine((valor) => (valor.length === 11 ? cpfValido(valor) : cnpjValido(valor)), {
    message: 'CPF ou CNPJ inválido.',
  });

/** Só CPF, com ou sem pontuação. Sai só com os dígitos. */
export const cpfSchema = z
  .string()
  .transform(soDigitos)
  .refine(cpfValido, { message: 'CPF inválido.' });

/**
 * Oculta parte do CPF nas listagens (dado pessoal). CNPJ é dado de empresa e aparece inteiro.
 * Ex.: 12345678909 → ***.456.789-**
 */
export function mascararDocumento(documento: string): string {
  if (documento.length === 11) {
    return `***.${documento.slice(3, 6)}.${documento.slice(6, 9)}-**`;
  }
  if (documento.length === 14) {
    return `${documento.slice(0, 2)}.${documento.slice(2, 5)}.${documento.slice(5, 8)}/${documento.slice(8, 12)}-${documento.slice(12)}`;
  }
  return '***';
}

export const statusLojaSchema = z.enum(['pendente', 'ativa', 'suspensa']);
export type StatusLoja = z.infer<typeof statusLojaSchema>;

/**
 * Por que a loja foi suspensa. Lista fixa: um texto livre poderia trazer dado pessoal. Só a equipe
 * vê o motivo; nenhuma resposta do painel do lojista ou da vitrine o leva.
 */
export const motivoSuspensaoSchema = z.enum([
  'falta_pagamento',
  'violacao_termos',
  'suspeita_fraude',
  'pedido_lojista',
  'outro',
]);
export type MotivoSuspensao = z.infer<typeof motivoSuspensaoSchema>;

/** POST /master/lojas/:id/suspender. Reativar não tem corpo. */
export const suspenderLojaEntradaSchema = z.object({ motivo: motivoSuspensaoSchema });
export type SuspenderLojaEntrada = z.infer<typeof suspenderLojaEntradaSchema>;

/**
 * POST /master/lojas. O dono entra pelo e-mail: se ainda não tem login, recebe um convite; se já
 * tem (um login para várias lojas), só ganha o vínculo e vê a loja no próximo acesso.
 */
export const cadastrarLojaEntradaSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  subdominio: subdominioSchema,
  documento: documentoSchema,
  dono: z.object({
    nome: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  }),
});
export type CadastrarLojaEntrada = z.infer<typeof cadastrarLojaEntradaSchema>;

/**
 * Loja vista pelo Master (detalhe, cadastro, ativação, suspensão e listagem). O documento vem sempre
 * mascarado quando for CPF (CNPJ inteiro); o completo só por GET /master/lojas/:id/documento.
 */
export const lojaRespostaSchema = z.object({
  id: z.uuid(),
  nome: z.string(),
  subdominio: z.string(),
  documentoMascarado: z.string(),
  status: statusLojaSchema,
  ativadaEm: z.iso.datetime().nullable(),
  /** Só com a loja suspensa. */
  suspensao: z.object({ em: z.iso.datetime(), motivo: motivoSuspensaoSchema }).nullable(),
  criadaEm: z.iso.datetime(),
});
export type LojaResposta = z.infer<typeof lojaRespostaSchema>;

/**
 * Convite para o dono definir a primeira senha (uso único). O link vai só para o e-mail dele: a
 * equipe não o vê.
 */
export const conviteRespostaSchema = z.object({
  expiraEm: z.iso.datetime(),
});
export type ConviteResposta = z.infer<typeof conviteRespostaSchema>;

/** Resposta do cadastro: `convite` é null quando o dono já tinha login. */
export const lojaCadastradaRespostaSchema = lojaRespostaSchema.extend({
  convite: conviteRespostaSchema.nullable(),
});
export type LojaCadastradaResposta = z.infer<typeof lojaCadastradaRespostaSchema>;

/** Item da listagem do Master: mesmo formato do detalhe. */
export const lojaResumoSchema = lojaRespostaSchema;
export type LojaResumo = LojaResposta;

/** GET /master/lojas/:id/documento: documento completo (permissão lojas.documento.ler, auditado). */
export const documentoLojaRespostaSchema = z.object({ documento: z.string() });
export type DocumentoLojaResposta = z.infer<typeof documentoLojaRespostaSchema>;

/** GET /master/lojas?busca=&pagina=&porPagina= (busca por nome, subdomínio ou documento). */
export const listarLojasConsultaSchema = z.object({
  busca: z.string().trim().min(1).max(120).optional(),
  pagina: z.coerce.number().int().min(1).default(1),
  porPagina: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListarLojasConsulta = z.infer<typeof listarLojasConsultaSchema>;

export const listaLojasRespostaSchema = z.object({
  itens: z.array(lojaResumoSchema),
  total: z.number().int().nonnegative(),
  pagina: z.number().int().min(1),
  porPagina: z.number().int().min(1),
});
export type ListaLojasResposta = z.infer<typeof listaLojasRespostaSchema>;

/** GET /painel/loja: a loja da sessão do lojista. */
export const lojaPainelRespostaSchema = z.object({
  id: z.uuid(),
  nome: z.string(),
  subdominio: z.string(),
  status: statusLojaSchema,
});
export type LojaPainelResposta = z.infer<typeof lojaPainelRespostaSchema>;
