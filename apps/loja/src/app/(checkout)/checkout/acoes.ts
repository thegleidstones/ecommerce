'use server';

import { randomUUID } from 'node:crypto';
import { cepSchema, chaveIdempotenciaSchema, checkoutEntradaSchema } from '@ecommerce/contratos';
import { redirect } from 'next/navigation';
import { exigirLoja, finalizarCompra, type RespostaComprador } from '../../../lib/api-vitrine';
import {
  cepDoCheckout,
  freteDoCheckout,
  gravarCepDoCheckout,
  gravarFreteDoCheckout,
} from '../../../lib/cep-checkout';
import { tokenDoCarrinho } from '../../../lib/carrinho';
import {
  CAMPOS_CHECKOUT,
  campoDoErro,
  idOpcaoFreteValido,
  interpretarCheckout,
  MENSAGENS_CAMPO,
  type CampoCheckout,
  type EstadoCheckout,
} from '../../../lib/checkout';
import { registrar } from '../../../lib/log';

/*
 * Server Actions do checkout (etapa 4b, fatia 3b). Funcionam sem JavaScript (o desafio anti-robô,
 * quando ligado, exige). A loja vem do Host e
 * o carrinho, do cookie: nada do formulário decide a loja, o carrinho, o CEP, o frete ou o preço. O total
 * enviado só serve para a API conferir (409 total_alterado).
 */

function texto(formulario: FormData, campo: string): string {
  const valor = formulario.get(campo);
  return typeof valor === 'string' ? valor.slice(0, 2048) : '';
}

/** Formulário do CEP: grava o cookie e volta ao checkout, que cota o frete. */
export async function definirCepAcao(formulario: FormData): Promise<void> {
  const cep = cepSchema.safeParse(texto(formulario, 'cep'));
  if (!cep.success) redirect('/checkout?erro=cep');
  await gravarCepDoCheckout(cep.data);
  redirect('/checkout');
}

/**
 * Escolha do frete (etapa 5, fatia 8c): grava só o id e volta ao checkout, que recalcula o total.
 * Id mal formado volta sem gravar; id fora da cotação a página ignora e a API recusa.
 */
export async function escolherFreteAcao(formulario: FormData): Promise<void> {
  const id = idOpcaoFreteValido(texto(formulario, 'opcaoFrete'));
  if (id) await gravarFreteDoCheckout(id);
  redirect('/checkout');
}

/** Formulário de compra (useActionState). Erro: volta com os valores enviados e um aviso. */
export async function finalizarCompraAcao(
  anterior: EstadoCheckout,
  formulario: FormData,
): Promise<EstadoCheckout> {
  const valores = Object.fromEntries(
    CAMPOS_CHECKOUT.map((campo) => [campo, texto(formulario, campo)]),
  ) as Record<CampoCheckout, string>;
  const chaveEnviada = chaveIdempotenciaSchema.safeParse(texto(formulario, 'chave'));
  const totalEnviado = Number(texto(formulario, 'totalEsperadoCentavos'));
  const estado: EstadoCheckout = {
    chave: chaveEnviada.success ? chaveEnviada.data : randomUUID(),
    totalCentavos: Number.isSafeInteger(totalEnviado) ? totalEnviado : anterior.totalCentavos,
    valores,
    erros: {},
    aviso: null,
    versao: anterior.versao + 1,
  };

  const contexto = await exigirLoja();
  const token = await tokenDoCarrinho();
  if (!token) redirect('/carrinho');
  const [cep, opcaoFreteId] = await Promise.all([cepDoCheckout(), freteDoCheckout()]);
  if (!cep) return { ...estado, aviso: 'sem_cep' };

  const entrada = checkoutEntradaSchema.safeParse({
    cliente: {
      email: valores.email,
      nome: valores.nome,
      cpf: valores.cpf,
      telefone: valores.telefone,
    },
    endereco: {
      cep,
      logradouro: valores.logradouro,
      numero: valores.numero,
      ...(valores.complemento.trim() ? { complemento: valores.complemento } : {}),
      bairro: valores.bairro,
      cidade: valores.cidade,
      uf: valores.uf,
    },
    metodoPagamento: valores.metodoPagamento,
    totalEsperadoCentavos: estado.totalCentavos,
    // Token do desafio anti-robô. Sem ele, quem decide é a API (400 se o desafio estiver ligado).
    verificacaoHumana: texto(formulario, 'verificacaoHumana') || undefined,
    // Sem escolha, a API usa a mais barata (a mesma que a página marca).
    ...(opcaoFreteId ? { opcaoFreteId } : {}),
  });
  if (!entrada.success) {
    const erros: EstadoCheckout['erros'] = {};
    for (const problema of entrada.error.issues) {
      const campo = campoDoErro(problema.path);
      if (campo) erros[campo] = MENSAGENS_CAMPO[campo];
    }
    return { ...estado, erros, aviso: 'invalido' };
  }

  let resposta: RespostaComprador;
  try {
    resposta = await finalizarCompra(contexto, token, estado.chave, entrada.data);
  } catch {
    // Rede ou tempo esgotado: a mesma chave pode ser reenviada (a API devolve o mesmo pedido).
    // Nada do comprador no log.
    registrar('warn', 'checkout: API da vitrine inacessível');
    return { ...estado, aviso: 'falha' };
  }

  const destino = interpretarCheckout(resposta.status, resposta.corpo);
  // redirect() fora de try/catch: ele funciona lançando uma exceção do Next.
  if (destino.tipo === 'pedido') redirect(`/pedido/${destino.pedidoId}`);
  if (destino.tipo === 'carrinho') {
    redirect(destino.erro ? `/carrinho?erro=${destino.erro}` : '/carrinho');
  }
  return {
    ...estado,
    aviso: destino.aviso,
    chave: destino.novaChave ? randomUUID() : estado.chave,
    totalCentavos: destino.totalCentavos ?? estado.totalCentavos,
  };
}
