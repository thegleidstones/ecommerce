import type { PessoaEquipe } from '@ecommerce/contratos';
import { ErroApi } from './api';
import type { Pode } from './lojas';

/** Situação numa etiqueta só: a pessoa desativada não entra, seja qual for o acesso. */
export function situacaoDaPessoa({ ativo, acesso }: Pick<PessoaEquipe, 'ativo' | 'acesso'>): {
  rotulo: string;
  classe: string;
} {
  if (!ativo) return { rotulo: 'Desativada', classe: 'etiqueta' };
  switch (acesso) {
    case 'completo':
      return { rotulo: 'Ativa', classe: 'etiqueta etiqueta-sucesso' };
    case 'bloqueado':
      return { rotulo: 'Bloqueada', classe: 'etiqueta etiqueta-alerta' };
    case 'aguardando_senha':
      return { rotulo: 'Falta definir a senha', classe: 'etiqueta etiqueta-alerta' };
    case 'aguardando_segundo_fator':
      return { rotulo: 'Falta o segundo fator', classe: 'etiqueta etiqueta-alerta' };
  }
}

/** Ações que a tela oferece para a pessoa. A API confere tudo de novo. */
export function acoesDaPessoa(
  pessoa: Pick<PessoaEquipe, 'id' | 'ativo' | 'acesso'>,
  euId: string,
  pode: Pode,
) {
  const altera = pode('equipe.gerir') && pessoa.id !== euId;
  return {
    mudarPapel: altera,
    desativar: altera && pessoa.ativo,
    reativar: altera && !pessoa.ativo,
    gerarLink: altera && pessoa.ativo,
    // Quem ainda vai definir a senha não tem segundo fator: o link de senha basta.
    refazerSegundoFator: altera && pessoa.ativo && pessoa.acesso !== 'aguardando_senha',
  };
}

/** O que volta a valer ao reativar depende de onde o acesso parou. */
export function textosDaReativacao({ nome, acesso }: Pick<PessoaEquipe, 'nome' | 'acesso'>): {
  pergunta: string;
  resultado: string;
} {
  switch (acesso) {
    case 'completo':
      return {
        pergunta: `Reativar ${nome}? A senha e o aplicativo de antes voltam a valer.`,
        resultado: `${nome} pode entrar de novo no Master.`,
      };
    case 'aguardando_segundo_fator':
      return {
        pergunta: `Reativar ${nome}? A senha de antes volta a valer, e quem entrar com ela cadastra o aplicativo autenticador.`,
        resultado: `${nome} pode entrar no Master e cadastrar o aplicativo.`,
      };
    case 'aguardando_senha':
    case 'bloqueado':
      return {
        pergunta: `Reativar ${nome}? Para entrar, a pessoa ainda vai precisar de um link de senha.`,
        resultado: `${nome} voltou à equipe. Gere um link de senha para liberar a entrada.`,
      };
  }
}

/** O token vai depois do `#`: o fragmento não chega a servidor nem a log nenhum. */
export function montarLink(origem: string, token: string): string {
  return `${origem}/definir-senha#token=${token}`;
}

/** O único conflito ao criar é o e-mail repetido. */
export function emailRepetido(erro: unknown): boolean {
  return erro instanceof ErroApi && erro.status === 409;
}
