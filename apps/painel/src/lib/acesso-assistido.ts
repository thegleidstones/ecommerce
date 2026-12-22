import { type AcessoAssistidoResposta, acessoAssistidoRespostaSchema } from '@ecommerce/contratos';
import { criarClienteApi } from '@ecommerce/ui/painel';
import { z } from 'zod';

/** Chave do `sessionStorage` com o acesso assistido desta aba (etapa 7, fatia 5b; decisão 0011). */
export const CHAVE_ACESSO = 'painel.acesso';

/** Chave com o motivo do fim: até a pessoa escolher, a aba não vira a do lojista por conta própria. */
const CHAVE_FIM = 'painel.acesso_fim';

const acessoDaAbaSchema = z.object({ id: z.uuid(), lojaId: z.uuid() });
/** Loja e acesso andam juntos: a loja escolhida pelo lojista (`painel.loja`) nunca vale aqui. */
export type AcessoDaAba = z.infer<typeof acessoDaAbaSchema>;

/**
 * O acesso já usado nesta página. Continua valendo depois de apagado do `sessionStorage`, até a página
 * recarregar: sem o cabeçalho, uma chamada atrasada valeria como a sessão de lojista da mesma pessoa.
 */
let daPagina: AcessoDaAba | null = null;

/** O acesso desta aba, ou `null` para o lojista. Estado malformado é ignorado. */
export function lerAcesso(): AcessoDaAba | null {
  if (daPagina || typeof sessionStorage === 'undefined') return daPagina;
  const guardado = sessionStorage.getItem(CHAVE_ACESSO);
  if (!guardado) return null;
  try {
    daPagina = acessoDaAbaSchema.safeParse(JSON.parse(guardado)).data ?? null;
  } catch {
    daPagina = null;
  }
  return daPagina;
}

export function guardarAcesso(acesso: AcessoDaAba): void {
  daPagina = acesso;
  sessionStorage.removeItem(CHAVE_FIM);
  sessionStorage.setItem(CHAVE_ACESSO, JSON.stringify(acesso));
}

/** Saída do lojista (ou senha nova): a aba volta a ser dele, inclusive nas chamadas seguintes. */
export function esquecerAcesso(): void {
  daPagina = null;
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.removeItem(CHAVE_ACESSO);
  sessionStorage.removeItem(CHAVE_FIM);
}

/** Lê o `#loja=…&acesso=…` do endereço que o Master abre. */
export function lerAcessoDoLink(fragmento: string): AcessoDaAba | null {
  const dados = new URLSearchParams(fragmento.replace(/^#/, ''));
  return (
    acessoDaAbaSchema.safeParse({ id: dados.get('acesso'), lojaId: dados.get('loja') }).data ?? null
  );
}

/** Confere na API um acesso que ainda não foi guardado. Não redireciona nem muda nada na aba. */
export function conferirAcesso(acesso: AcessoDaAba): Promise<AcessoAssistidoResposta> {
  return criarClienteApi({
    baseUrl: process.env.NEXT_PUBLIC_API_URL,
    lerLoja: () => acesso.lojaId,
    lerAcessoAssistido: () => acesso.id,
  }).requisitar('/painel/acesso-assistido', acessoAssistidoRespostaSchema);
}

/**
 * `encerrado`: a pessoa encerrou; `tempo`: o prazo acabou com a tela aberta; `sessao`: a sessão do
 * Master terminou; `invalido`: a API recusou o acesso (não diz por quê).
 */
export const motivoFimSchema = z.enum(['encerrado', 'tempo', 'sessao', 'invalido']);
export type MotivoFim = z.infer<typeof motivoFimSchema>;

let fim: MotivoFim | null = null;

/**
 * Apaga o acesso e recarrega na tela de fim, nunca em /entrar, que é o login do lojista. Vale o
 * primeiro motivo: as chamadas que ainda estavam no ar falham depois dele.
 */
export function irParaFim(motivo: MotivoFim): void {
  if (typeof window === 'undefined') return;
  fim ??= motivo;
  sessionStorage.removeItem(CHAVE_ACESSO);
  sessionStorage.setItem(CHAVE_FIM, fim);
  window.location.replace(`/acesso-assistido/fim?motivo=${fim}`);
}

/**
 * O acesso desta aba já terminou, e a pessoa não escolheu usá-la como lojista. Sem isto, "voltar" do
 * navegador abriria o painel com a sessão de lojista dela, sem a faixa.
 */
export function lerFim(): MotivoFim | null {
  if (typeof sessionStorage === 'undefined') return null;
  return motivoFimSchema.safeParse(sessionStorage.getItem(CHAVE_FIM)).data ?? null;
}

/** Minutos para mostrar na faixa: 1 até o fim do último. */
export function minutosRestantes(fimEm: number, agora: number): number {
  return Math.max(0, Math.ceil((fimEm - agora) / 60_000));
}
