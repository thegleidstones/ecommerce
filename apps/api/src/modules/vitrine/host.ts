import { subdominioSchema } from '@ecommerce/contratos';

/**
 * Subdomínio da loja a partir do Host (seção 7): `<subdominio>.<DOMINIO_LOJAS>`, com um único
 * rótulo antes do domínio. Ignora porta, maiúsculas e o ponto final. Devolve null para endereço
 * fora do domínio das lojas, com mais de um rótulo, inválido ou reservado (www, api, painel...).
 * Domínio próprio do lojista entra depois (tabela dominios).
 */
export function subdominioDoHost(host: string, dominioLojas: string): string | null {
  let nome = host.trim().toLowerCase();
  if (nome.length === 0 || nome.length > 253 || nome.startsWith('[')) return null;
  nome = nome.replace(/:\d{1,5}$/, '').replace(/\.$/, '');
  const sufixo = `.${dominioLojas.toLowerCase()}`;
  if (!nome.endsWith(sufixo)) return null;
  const rotulo = nome.slice(0, -sufixo.length);
  if (rotulo.includes('.')) return null;
  const resultado = subdominioSchema.safeParse(rotulo);
  return resultado.success && resultado.data === rotulo ? rotulo : null;
}
