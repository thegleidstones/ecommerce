/**
 * Link `mailto:` do contato da loja. O endereço vem do lojista: tudo é codificado, menos o `@`,
 * para `?` e `&` não virarem assunto, corpo ou cópia.
 */
export const linkDeEmail = (email: string) =>
  `mailto:${encodeURIComponent(email).replaceAll('%40', '@')}`;
