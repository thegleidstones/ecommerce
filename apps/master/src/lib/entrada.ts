import {
  type CadastroTotpResposta,
  cadastroTotpRespostaSchema,
  codigoRecuperacaoSchema,
  codigosRecuperacaoRespostaSchema,
  codigoTotpSchema,
  type EntrarEntrada,
  entrarRespostaSchema,
} from '@ecommerce/contratos';
import { z } from 'zod';
import { type ClienteApi, ErroApi, mensagemDeErro } from './api';

/** Etapas da entrada. O segredo e os códigos vivem só aqui, na memória da tela. */
export type EtapaTela =
  | { tipo: 'verificando' }
  | { tipo: 'senha' }
  | { tipo: 'segundo_fator' }
  | { tipo: 'cadastro'; dados: CadastroTotpResposta }
  | { tipo: 'codigos'; codigos: string[] }
  | { tipo: 'concluida' };

export type ModoCodigo = 'aplicativo' | 'recuperacao';

const semEspacos = z.string().transform((valor) => valor.replace(/\s/g, ''));

/**
 * Um schema por modo: a união do contrato daria uma mensagem genérica. Os espaços saem antes
 * porque os aplicativos mostram "123 456".
 */
export const FORMULARIO_CODIGO = {
  aplicativo: z.object({ codigo: semEspacos.pipe(codigoTotpSchema) }),
  recuperacao: z.object({ codigo: semEspacos.pipe(codigoRecuperacaoSchema) }),
} satisfies Record<ModoCodigo, z.ZodType>;

const POST = { metodo: 'POST', semRedirecionar: true } as const;

/**
 * Confere a senha e já pede o segredo de quem vai cadastrar o segundo fator. Nunca num
 * `useEffect`: no modo estrito ele roda duas vezes, e o segundo segredo invalidaria o primeiro.
 */
export async function enviarSenha(api: ClienteApi, entrada: EntrarEntrada): Promise<EtapaTela> {
  const { etapa } = await api.requisitar('/master/auth/entrar', entrarRespostaSchema, {
    ...POST,
    corpo: entrada,
  });
  if (etapa === 'concluido') return { tipo: 'concluida' };
  if (etapa === 'segundo_fator') return { tipo: 'segundo_fator' };
  const dados = await api.requisitar(
    '/master/auth/segundo-fator/cadastro',
    cadastroTotpRespostaSchema,
    POST,
  );
  return { tipo: 'cadastro', dados };
}

export async function enviarSegundoFator(api: ClienteApi, codigo: string): Promise<EtapaTela> {
  await api.requisitar('/master/auth/segundo-fator', entrarRespostaSchema, {
    ...POST,
    corpo: { codigo },
  });
  return { tipo: 'concluida' };
}

export async function confirmarCadastro(api: ClienteApi, codigo: string): Promise<EtapaTela> {
  const { codigos } = await api.requisitar(
    '/master/auth/segundo-fator/confirmar',
    codigosRecuperacaoRespostaSchema,
    { ...POST, corpo: { codigo } },
  );
  return { tipo: 'codigos', codigos };
}

/** A API usa 401 para tudo no código; só esta mensagem permite tentar de novo na mesma etapa. */
const CODIGO_INCORRETO = 'Código incorreto.';

/**
 * Para onde ir depois de um erro. Verificação expirada ou tentativas demais (401) e acesso não
 * liberado (403) voltam à senha; código errado, 429 e falha de rede ficam na etapa.
 */
export function depoisDoErro(
  etapa: EtapaTela,
  erro: unknown,
): { etapa: EtapaTela; mensagem: string } {
  const mensagem = mensagemDeErro(erro);
  const recomecar =
    erro instanceof ErroApi &&
    (erro.status === 403 || (erro.status === 401 && mensagem !== CODIGO_INCORRETO));
  return { etapa: recomecar ? { tipo: 'senha' } : etapa, mensagem };
}

/** Segredo em grupos de 4, para digitar no aplicativo. */
export function agruparSegredo(segredo: string): string {
  return segredo.match(/.{1,4}/g)?.join(' ') ?? '';
}
