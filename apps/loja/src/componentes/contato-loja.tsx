import { linkDeEmail } from '../lib/contato';

/** "Fale com a loja" com o e-mail público dela; sem contato, nada. */
export function ContatoLoja({ email }: { email: string | null }) {
  if (!email) return null;
  return (
    <p className="contato-loja">
      Fale com a loja: <a href={linkDeEmail(email)}>{email}</a>
    </p>
  );
}
