import { Inter, Lora, Montserrat, Playfair_Display, Poppins } from 'next/font/google';

/*
 * Fontes da lista fechada do tema (FONTES_TEMA). O next/font baixa os arquivos no build e a loja
 * os serve do próprio domínio (CSP sem terceiros). Cada uma define a variável de VARIAVEIS_FONTE
 * no contrato (o next/font exige as opções literais aqui). Sem preload: o navegador só baixa a
 * fonte que o tema da loja usa de fato.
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

/** Classes que declaram as variáveis de família no <html>. */
export const classesFontes = [inter, montserrat, poppins, lora, playfair]
  .map((fonte) => fonte.variable)
  .join(' ');
