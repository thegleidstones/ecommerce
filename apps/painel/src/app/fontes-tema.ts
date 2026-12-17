import { Inter, Lora, Montserrat, Playfair_Display, Poppins } from 'next/font/google';

/*
 * Fontes da lista fechada do tema (FONTES_TEMA), as mesmas de apps/loja/src/app/fontes.ts, para a
 * pré-visualização e as amostras da tela Aparência. O next/font baixa os arquivos no build e o painel
 * os serve do próprio domínio (export estático, sem terceiros). Cada uma define a variável de
 * VARIAVEIS_FONTE do contrato (o next/font exige as opções literais aqui). Sem preload: o navegador
 * só baixa a fonte que aparece na tela.
 */
const inter = Inter({
  subsets: ['latin'],
  display: 'swap',
  preload: false,
  variable: '--loja-familia-inter',
});
const montserrat = Montserrat({
  subsets: ['latin'],
  display: 'swap',
  preload: false,
  variable: '--loja-familia-montserrat',
});
const poppins = Poppins({
  subsets: ['latin'],
  display: 'swap',
  preload: false,
  weight: ['400', '600', '700'],
  variable: '--loja-familia-poppins',
});
const lora = Lora({
  subsets: ['latin'],
  display: 'swap',
  preload: false,
  variable: '--loja-familia-lora',
});
const playfair = Playfair_Display({
  subsets: ['latin'],
  display: 'swap',
  preload: false,
  variable: '--loja-familia-playfair',
});

/** Classes que declaram as variáveis de família (só no contêiner da tela Aparência). */
export const classesFontes = [inter, montserrat, poppins, lora, playfair]
  .map((fonte) => fonte.variable)
  .join(' ');
