import { type ConteudoEmail, dataHora, montarMoldura, paragrafo, umaLinha } from './base.js';

export interface DadosSenhaAlterada {
  plataforma: string;
  alteradaEm: Date;
}

/** Aviso de senha trocada. Sem link: quem recebe um aviso falso não aprende a clicar nele. */
export function senhaAlterada(dados: DadosSenhaAlterada): ConteudoEmail {
  const aviso = `A senha do painel do lojista foi alterada em ${dataHora(dados.alteradaEm)}.`;
  const foiVoce = 'Se foi você, não precisa fazer nada.';
  const naoFoi =
    'Se não foi você, abra o painel, use "Esqueci a senha" para criar outra e fale com a equipe da plataforma.';
  return montarMoldura({
    assunto: 'A senha do painel foi alterada',
    marca: umaLinha(dados.plataforma),
    titulo: 'A sua senha foi alterada',
    blocos: [aviso, foiVoce, naoFoi].map((texto) => ({ html: paragrafo(texto), texto })),
    rodape: ['Este e-mail não recebe respostas.'],
  });
}
