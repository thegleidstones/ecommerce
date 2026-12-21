/**
 * Erro normalizado de qualquer provedor (pagamento, frete). A mensagem é em português e nunca traz
 * dado pessoal nem resposta crua do provedor. `repetivel=false`: tentar de novo não muda nada (vai
 * para a fila de problemas).
 */
export class ErroProvedorIntegracao extends Error {
  constructor(
    readonly codigo: string,
    mensagem: string,
    readonly repetivel: boolean,
  ) {
    super(mensagem);
    this.name = 'ErroProvedorIntegracao';
  }
}
