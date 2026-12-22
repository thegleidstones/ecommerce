'use client';

import { type PropsSenhaPorLink, SenhaPorLink as SenhaPorLinkComum } from '@ecommerce/ui/painel';
import { api } from '../lib/api';
import { sair } from '../lib/sessao';
import '../lib/validacao';

/** Senha nova por um link do e-mail. `consulta`: aviso em /entrar (ver AVISOS_DE_SENHA). */
export function SenhaPorLink({
  consulta,
  ...props
}: Omit<PropsSenhaPorLink, 'api' | 'aoConcluir'> & { consulta: string }) {
  return <SenhaPorLinkComum {...props} api={api} aoConcluir={() => sair(consulta)} />;
}
