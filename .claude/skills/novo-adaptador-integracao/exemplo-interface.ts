// Exemplo de interface comum para gateways de pagamento (ajuste por categoria).
export interface GatewayPagamento {
  readonly codigo: string; // ex.: 'mercadopago', 'asaas'

  testarConexao(cred: Credenciais): Promise<ResultadoTeste>;

  criarCobranca(
    cred: Credenciais,
    dados: NovaCobranca,
    idempotencyKey: string,
  ): Promise<Cobranca>;

  consultarCobranca(cred: Credenciais, idExterno: string): Promise<Cobranca>;

  estornar(
    cred: Credenciais,
    idExterno: string,
    idempotencyKey: string,
    valor?: number,
  ): Promise<Estorno>;

  // Valida a assinatura, se houver. O estado real SEMPRE é confirmado
  // com consultarCobranca antes de atualizar o pedido.
  validarWebhook(
    cred: Credenciais,
    headers: Record<string, string>,
    corpo: unknown,
  ): ResultadoWebhook;
}
