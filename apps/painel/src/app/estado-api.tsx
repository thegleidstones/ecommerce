'use client';

import { useEffect, useState } from 'react';
import { buscarSaude, type ResultadoSaude } from '../lib/saude';

export function EstadoApi() {
  const [resultado, setResultado] = useState<ResultadoSaude | null>(null);

  useEffect(() => {
    void buscarSaude(process.env.NEXT_PUBLIC_API_URL).then(setResultado);
  }, []);

  if (!resultado) return <p>Verificando a API…</p>;
  if (resultado.tipo === 'erro') return <p role="alert">API: {resultado.motivo}</p>;

  const { dados } = resultado;
  return (
    <section aria-label="Estado da API">
      <p>
        API: <strong>{dados.status === 'ok' ? 'pronta' : 'indisponível'}</strong> (versão{' '}
        {dados.versao})
      </p>
      <ul>
        <li>Postgres: {dados.dependencias.postgres.status}</li>
        <li>Redis: {dados.dependencias.redis.status}</li>
      </ul>
    </section>
  );
}
