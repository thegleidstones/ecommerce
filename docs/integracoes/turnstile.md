# Turnstile (desafio anti-robô do checkout)

Adaptador de `VerificadorHumano` para o Turnstile da Cloudflare (`apps/api/src/modules/verificacao-humana/`), feito na etapa 5, fatia 7. Decisões em `docs/decisoes/0006-checkout-pedidos.md` (seção "Fatia 7 da etapa 5"). Documentação oficial: developers.cloudflare.com/turnstile.

## Como funciona
1. A loja lê `verificacao` em `GET /vitrine/pagamento`. A API é a única fonte da chave do site: a loja não tem variável do Turnstile.
2. O checkout desenha o desafio (`desafio-humano.tsx`, `action: checkout`). O token vale 5 minutos e uma vez; cada resposta do servidor remonta o formulário e gera um token novo.
3. A API confere o token no `siteverify` depois dos tetos e antes de criar o pedido.

| Resposta da Cloudflare | API | O que o comprador vê |
|---|---|---|
| aprovado, com `action = checkout` e `hostname` dentro de `DOMINIO_LOJAS` | segue | pedido |
| token ausente, inválido, vencido, repetido ou de outra página | 400 `verificacao_humana` | "Não foi possível confirmar que você não é um robô" |
| rede, tempo esgotado, 5xx, resposta inesperada ou chave secreta recusada | 503 `verificacao_indisponivel` | "Tente de novo em instantes" (mesma chave de idempotência) |

O IP do comprador **não** é enviado pela API. O navegador dele, porém, fala direto com a Cloudflare para resolver o desafio.

## Configuração (só a API)
| Variável | Padrão | Uso |
|---|---|---|
| `VERIFICADOR_HUMANO` | `falso` | `turnstile` liga o desafio. O worker lê a mesma variável, mas não precisa das chaves. |
| `TURNSTILE_CHAVE_SITE` | — | Pública, vai para a página. |
| `TURNSTILE_CHAVE_SECRETA` | — | Segredo: cofre do ambiente, nunca no repositório nem no worker. |
| `TURNSTILE_URL` | `https://challenges.cloudflare.com/turnstile/v0/siteverify` | Em produção, só https. |
| `TURNSTILE_TIMEOUT_MS` | `3000` | Até 4000: a loja espera a API por 5 s. |

## Criar o widget (produção)
1. No painel da Cloudflare: Turnstile > Add widget. Modo **Managed**.
2. Hostname: o `DOMINIO_LOJAS` (ex.: `lojas.exemplo.com.br`). Um hostname cobre os subdomínios, ou seja, todas as lojas. Não inclua `localhost`.
3. Guarde a chave secreta no cofre do ambiente e defina as duas variáveis na API.

**Ordem para ligar:** publique primeiro a API e a loja desta versão com `VERIFICADOR_HUMANO=falso`; só depois mude para `turnstile`. Uma loja antiga com o desafio ligado teria todo checkout recusado (400).

**Trocar a chave secreta:** no painel, use a rotação da chave (Rotate secret key), atualize a variável e reinicie a API. Confira no painel por quanto tempo a chave antiga ainda vale: com ela recusada, o checkout responde 503 e o log mostra `invalid-input-secret`.

## Chaves de teste
Públicas, da documentação da Cloudflare. Valem em qualquer domínio, inclusive `aurora.lojas.localhost`. A produção as recusa, salvo com `PERMITIR_ADAPTADORES_FALSOS=sim` (compose local).

| Efeito | Chave do site | Chave secreta |
|---|---|---|
| Sempre aprova | `1x00000000000000000000AA` | `1x0000000000000000000000000000000AA` |
| Sempre bloqueia | `2x00000000000000000000AB` | `2x0000000000000000000000000000000AA` |
| Token já usado | `1x00000000000000000000AA` | `3x0000000000000000000000000000000AA` |
| Desafio interativo | `3x00000000000000000000FF` | `1x0000000000000000000000000000000AA` |

Com elas, a Cloudflare responde `hostname: example.com`, sem `action`: a conferência desses dois campos é dispensada **só** quando a chave secreta é de teste. Os testes automáticos usam um servidor falso (`apps/api/test/apoio/turnstile-falso.ts`), nunca a Cloudflare.

## Pendências
- **Widget real no domínio de produção:** não verificado. Conferir lá `action`, `hostname` e a CSP.
- **Domínio próprio do lojista:** a API recusa desafio resolvido fora de `DOMINIO_LOJAS`, e cada domínio precisa estar no widget (plano gratuito: 10 hostnames por widget e 20 widgets). Planejar junto com os domínios próprios.
- **Aviso de privacidade (jurídico):** o navegador do comprador se comunica com a Cloudflare no checkout. Incluir no aviso de privacidade; base legal a definir com o jurídico.
