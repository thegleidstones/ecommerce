'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { exigirLoja, simularPagamento } from '../../../../lib/api-vitrine';
import { tokenDoCarrinho } from '../../../../lib/carrinho';
import { registrar } from '../../../../lib/log';

/*
 * Botão "Simular pagamento (teste)" (fatia 4b). Funciona sem JavaScript. A loja vem do Host e o
 * carrinho, do cookie; do formulário só o id do pedido, conferido como UUID. A API só aceita com o
 * provedor falso e o pedido deste carrinho.
 */
export async function simularPagamentoAcao(formulario: FormData): Promise<void> {
  const valor = formulario.get('pedidoId');
  const id = z.uuid().safeParse(typeof valor === 'string' ? valor : '');
  if (!id.success) redirect('/');
  const contexto = await exigirLoja();
  const token = await tokenDoCarrinho();
  if (!token) redirect(`/pedido/${id.data}`);
  const resultado = await simularPagamento(contexto, token, id.data);
  // Só o desfecho no log, nada do comprador.
  if (resultado === 'erro') registrar('warn', 'simulação de pagamento falhou');
  // O pago aparece no refresh da página (a confirmação é assíncrona).
  redirect(`/pedido/${id.data}`);
}
