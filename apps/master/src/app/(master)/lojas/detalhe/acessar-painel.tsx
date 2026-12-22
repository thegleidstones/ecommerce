'use client';

import {
  type IniciarAcessoAssistidoEntrada,
  iniciarAcessoAssistidoEntradaSchema,
  type MotivoAcessoAssistido,
  motivoAcessoAssistidoSchema,
} from '@ecommerce/contratos';
import { Campo } from '@ecommerce/ui/painel';
import { useRef, useState } from 'react';
import { Confirmacao } from '../../../../componentes/confirmacao';
import { ROTULO_MOTIVO_ACESSO } from '../../../../lib/textos';

interface PropsAcessarPainel {
  nomeLoja: string;
  ocupado: boolean;
  desabilitado: boolean;
  /** Chamado direto do clique: a aba nova precisa abrir antes de qualquer espera. */
  aoAcessar: (entrada: IniciarAcessoAssistidoEntrada) => Promise<void>;
}

/** Acesso assistido (etapa 7, fatia 5b): motivo e abertura do painel da loja em outra aba. */
export function AcessarPainel({ nomeLoja, ocupado, desabilitado, aoAcessar }: PropsAcessarPainel) {
  const [motivo, setMotivo] = useState<MotivoAcessoAssistido | ''>('');
  const [chamado, setChamado] = useState('');
  const [erros, setErros] = useState<{ motivo?: string; chamado?: string }>({});
  const campoMotivo = useRef<HTMLSelectElement>(null);
  const campoChamado = useRef<HTMLInputElement>(null);

  function limpar() {
    setMotivo('');
    setChamado('');
    setErros({});
  }

  async function acessar(): Promise<boolean> {
    const entrada = iniciarAcessoAssistidoEntradaSchema.safeParse({
      motivo,
      chamado: chamado.trim() || undefined,
    });
    if (!entrada.success) {
      const doChamado = entrada.error.issues.find((p) => p.path[0] === 'chamado')?.message;
      setErros({
        ...(motivo ? {} : { motivo: 'Escolha o motivo.' }),
        ...(doChamado ? { chamado: doChamado } : {}),
      });
      (motivo ? campoChamado : campoMotivo).current?.focus();
      return false;
    }
    await aoAcessar(entrada.data);
    limpar();
    return true;
  }

  return (
    <section className="secao" aria-labelledby="titulo-acessar">
      <h2 id="titulo-acessar">Acessar painel</h2>
      <Confirmacao
        descricao="Abre o painel desta loja em outra aba, com o que o dono pode fazer."
        rotulo="Acessar painel"
        pergunta={`Acessar o painel de ${nomeLoja}? Vale por 60 minutos, e cada passo fica registrado. O lojista vê no histórico que a equipe de suporte entrou e o que mudou. Se você já tiver um acesso aberto a esta loja, ele é encerrado.`}
        rotuloConfirmar="Abrir painel da loja"
        ocupado={ocupado}
        desabilitado={desabilitado}
        aoConfirmar={acessar}
        aoVoltar={limpar}
      >
        <Campo
          id="motivo-acesso"
          rotulo="Motivo"
          dica="Só a equipe da plataforma vê."
          erro={erros.motivo}
        >
          {(atributos) => (
            <select
              {...atributos}
              ref={campoMotivo}
              required
              value={motivo}
              disabled={desabilitado}
              onChange={(evento) => {
                setMotivo(motivoAcessoAssistidoSchema.safeParse(evento.target.value).data ?? '');
                setErros((atuais) => ({ ...atuais, motivo: undefined }));
              }}
            >
              <option value="">Escolha…</option>
              {motivoAcessoAssistidoSchema.options.map((opcao) => (
                <option key={opcao} value={opcao}>
                  {ROTULO_MOTIVO_ACESSO[opcao]}
                </option>
              ))}
            </select>
          )}
        </Campo>
        <Campo id="chamado-acesso" rotulo="Número do chamado (opcional)" erro={erros.chamado}>
          {(atributos) => (
            <input
              {...atributos}
              ref={campoChamado}
              type="text"
              autoComplete="off"
              maxLength={30}
              value={chamado}
              disabled={desabilitado}
              onChange={(evento) => {
                setChamado(evento.target.value);
                setErros((atuais) => ({ ...atuais, chamado: undefined }));
              }}
            />
          )}
        </Campo>
      </Confirmacao>
    </section>
  );
}
