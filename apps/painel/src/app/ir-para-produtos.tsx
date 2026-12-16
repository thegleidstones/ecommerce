'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Export estático não tem redirecionamento no servidor: a raiz leva aos produtos no navegador. */
export function IrParaProdutos() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/produtos');
  }, [router]);
  return (
    <p>
      Abrindo… Se nada acontecer, <Link href="/produtos">vá para os produtos</Link>.
    </p>
  );
}
