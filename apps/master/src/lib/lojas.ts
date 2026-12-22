import {
  type ConviteResposta,
  type LojaResposta,
  mascararDocumento,
  type PermissaoEquipe,
} from '@ecommerce/contratos';
import { formatarDataHora } from '@ecommerce/ui/painel';
import { ErroApi } from './api';

export type Pode = (permissao: PermissaoEquipe) => boolean;

/** Ações que a tela oferece para a loja. A API confere a permissão de novo. */
export function acoesDaLoja(loja: Pick<LojaResposta, 'status' | 'documentoMascarado'>, pode: Pode) {
  return {
    ativar: loja.status === 'pendente' && pode('lojas.ativar'),
    suspender: loja.status === 'ativa' && pode('lojas.suspender'),
    reativar: loja.status === 'suspensa' && pode('lojas.suspender'),
    // Em qualquer status: a suspensa é a que mais precisa.
    acessar: pode('lojas.acessar'),
    convidar: pode('lojas.convidar_dono'),
    // O CNPJ já aparece inteiro: consultar de novo só geraria um registro de auditoria à toa.
    verDocumento: loja.documentoMascarado.includes('*') && pode('lojas.documento.ler'),
  };
}

/** "Vai para o e-mail", e não "foi enviado": quem envia é o worker, depois desta resposta. */
export function textoConvite(convite: ConviteResposta | null): string {
  if (!convite) {
    return 'O dono já tinha login: a loja foi vinculada a ele, sem convite. Ela aparece no próximo acesso dele ao painel.';
  }
  return `O convite para definir a senha vai para o e-mail do dono e vale até ${formatarDataHora(convite.expiraEm)}.`;
}

/** Documento completo (só dígitos) para leitura. O `mascararDocumento` já formata o CNPJ. */
export function formatarDocumento(digitos: string): string {
  const cpf = /^(\d{3})(\d{3})(\d{3})(\d{2})$/.exec(digitos);
  if (cpf) return `${cpf[1]}.${cpf[2]}.${cpf[3]}-${cpf[4]}`;
  return digitos.length === 14 ? mascararDocumento(digitos) : digitos;
}

/** O cadastro tem dois 409: subdomínio em uso e e-mail do dono com convite pendente. */
export function campoDoConflito(erro: unknown): 'subdominio' | 'dono.email' | null {
  if (!(erro instanceof ErroApi) || erro.status !== 409) return null;
  if (erro.message.startsWith('Este subdomínio')) return 'subdominio';
  if (erro.message.startsWith('Este e-mail')) return 'dono.email';
  return null;
}

/** "O dono já definiu a senha" e o convite simultâneo (409) são avisos, não falhas. */
export function tipoDoErro(erro: unknown): 'alerta' | 'erro' {
  return erro instanceof ErroApi && erro.status === 409 ? 'alerta' : 'erro';
}
