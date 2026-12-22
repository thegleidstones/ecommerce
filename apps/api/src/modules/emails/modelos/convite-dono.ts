import {
  botao,
  type ConteudoEmail,
  dataHora,
  montarMoldura,
  nomeNoCabecalho,
  paragrafo,
  umaLinha,
} from './base.js';

export interface DadosConviteDono {
  plataforma: string;
  lojaNome: string;
  /** Página do painel com o token no fragmento. */
  link: string;
  expiraEm: Date;
}

/** Convite para o dono criar a primeira senha. É da plataforma, não da loja. */
export function conviteDono(dados: DadosConviteDono): ConteudoEmail {
  const loja = umaLinha(dados.lojaNome) || 'Loja';
  const convite = `A loja ${loja} foi cadastrada, e este e-mail dá acesso ao painel dela. Crie a sua senha para entrar.`;
  const prazo = `O link vale até ${dataHora(dados.expiraEm)} e só pode ser usado uma vez.`;
  return montarMoldura({
    assunto: `Crie a sua senha para entrar no painel da ${nomeNoCabecalho(dados.lojaNome)}`,
    marca: umaLinha(dados.plataforma),
    titulo: 'Crie a sua senha',
    blocos: [
      {
        html: paragrafo(convite) + botao(dados.link, 'Criar minha senha'),
        texto: `${convite}\n${dados.link}`,
      },
      { html: paragrafo(prazo), texto: prazo },
    ],
    rodape: [
      'Não encaminhe este e-mail: quem tiver o link pode criar a senha no seu lugar.',
      'Se você não esperava este convite, ignore esta mensagem.',
      'Este e-mail não recebe respostas.',
    ],
  });
}
