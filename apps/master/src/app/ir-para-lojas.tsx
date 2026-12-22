'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Export estático não tem redirecionamento no servidor: a raiz leva às lojas no navegador. */
export function IrParaLojas() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/lojas');
  }, [router]);
  return (
    <p>
      Abrindo… Se nada acontecer, <Link href="/lojas">vá para as lojas</Link>.
    </p>
  );
}
