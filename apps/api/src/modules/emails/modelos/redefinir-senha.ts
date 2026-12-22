import { botao, type ConteudoEmail, dataHora, montarMoldura, paragrafo, umaLinha } from './base.js';

export interface DadosRedefinirSenha {
  plataforma: string;
  /** Página do painel com o token no fragmento. */
  link: string;
  expiraEm: Date;
}

/** Link para o lojista criar outra senha. É da plataforma, sem o nome do usuário nem o da loja. */
export function redefinirSenha(dados: DadosRedefinirSenha): ConteudoEmail {
  const pedido = 'Recebemos um pedido para trocar a senha do painel do lojista.';
  const prazo = `O link vale até ${dataHora(dados.expiraEm)} e só pode ser usado uma vez.`;
  return montarMoldura({
    assunto: 'Crie uma senha nova para o painel',
    marca: umaLinha(dados.plataforma),
    titulo: 'Crie uma senha nova',
    blocos: [
      {
        html: paragrafo(pedido) + botao(dados.link, 'Criar senha nova'),
        texto: `${pedido}\n${dados.link}`,
      },
      { html: paragrafo(prazo), texto: prazo },
    ],
    rodape: [
      'Se não foi você quem pediu, ignore esta mensagem: a sua senha continua a mesma.',
      'Não encaminhe este e-mail: quem tiver o link pode trocar a senha no seu lugar.',
      'Este e-mail não recebe respostas.',
    ],
  });
}
