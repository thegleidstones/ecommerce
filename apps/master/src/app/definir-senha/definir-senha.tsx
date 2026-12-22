'use client';

import { SenhaPorLink } from '@ecommerce/ui/painel';
import type { ReactNode } from 'react';
import { api } from '../../lib/api';
import { CONSULTA_SENHA_DEFINIDA } from '../../lib/entrada';
import { sairParaEntrar, useRecarregarAoRestaurar } from '../../lib/sessao';
import '../../lib/validacao';

export function DefinirSenha({ children }: { children: ReactNode }) {
  // O "voltar" restauraria a página com o token e a senha digitada.
  useRecarregarAoRestaurar();
  return (
    <SenhaPorLink
      api={api}
      rota="/master/auth/definir-senha"
      parametro="token"
      rotuloBotao="Definir senha"
      aoConcluir={() => sairParaEntrar(CONSULTA_SENHA_DEFINIDA)}
      textoRecusado="Ele venceu, já foi usado ou foi trocado por um mais novo. Peça outro a um administrador."
      textoIncompleto="Abra o endereço completo que você recebeu. Se não funcionar, peça outro a um administrador."
    >
      {children}
    </SenhaPorLink>
  );
}
