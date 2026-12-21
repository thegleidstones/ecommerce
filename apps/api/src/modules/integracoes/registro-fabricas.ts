import type { AmbienteIntegracao } from '@ecommerce/contratos';
import type { IntegracaoParaAdaptador } from './integracoes.leitura.js';

export interface CredenciaisPreparadas {
  guardar: Readonly<Record<string, unknown>>;
  /** Só o fim da chave (ex.: "…a1b2"), ou null. Nunca o segredo. */
  dica: string | null;
}

/** O que as rotas do painel e o teste de conexão usam da fábrica de um provedor. */
export interface FabricaIntegracao {
  /**
   * O que guardar (cifrado) das credenciais já validadas pelo contrato, e a dica para o lojista.
   * Sem o método: guarda como vieram, sem dica.
   */
  prepararCredenciais?(credenciais: Readonly<Record<string, unknown>>): CredenciaisPreparadas;
  /**
   * O ambiente da integração vale aqui (o sandbox não vale em produção). Sem o método: todos os que
   * o contrato aceita.
   */
  ambientePermitido?(ambiente: AmbienteIntegracao): boolean;
}

/** Registro de fábricas de uma categoria (FabricasPagamento, FabricasFrete). */
export interface RegistroFabricas {
  /** A fábrica do provedor, só se disponível neste ambiente. */
  fabrica(nome: string): FabricaIntegracao | null;
  semCredenciais(nome: string): boolean;
  /** null se o provedor, ou o ambiente da integração, não vale neste ambiente. */
  montar(integracao: IntegracaoParaAdaptador): { testarConexao(): Promise<void> } | null;
}
