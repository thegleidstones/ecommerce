'use client';

/** Falha no próprio layout (por exemplo, a API fora do ar ao buscar a loja). */
export default function ErroGlobal() {
  return (
    <html lang="pt-BR">
      <body>
        <main>
          <h1>Loja indisponível no momento</h1>
          <p>Tente de novo em instantes.</p>
        </main>
      </body>
    </html>
  );
}
