# 0011: Painel Master (`apps/master`)

Data: 22/12/2026. Situação: **Em andamento** (etapa 7; fatia 1 feita em 22/12/2026). Plano: `docs/planos/etapa-7-painel-master.md`.

**Decidido com o usuário em 22/12/2026:** o Master vem antes da NF-e, porque a API fiscal ainda não foi escolhida.

## Fatia 1: entrada com segundo fator e lojas

Sem mudança de contrato, banco ou rotas (na API, só o log de requisição mudou, ver Limites): as telas usam o que as decisões 0002 e 0003 já deixaram na API.

| Tema | Decisão | Motivo |
|---|---|---|
| Aplicação | Next.js com exportação estática, porta 3003 em desenvolvimento, na base de `apps/painel`. | Separação da ARQUITETURA, seção 6. |
| Código comum | `@ecommerce/ui/painel` e `@ecommerce/ui/painel.css`: componentes, cliente da API, formatos, mensagens do Zod e estilos. No painel do lojista, os arquivos antigos viraram reexportações. | Uma versão só, sem mexer nas telas que já os importam. |
| Loja escolhida | O cliente do Master não tem `lerLoja`: `x-loja` nunca é enviado (com teste). | A equipe não age como lojista. |
| QR do segundo fator | Desenhado no navegador com `qrcode.react`, com a chave em texto ao lado. | O segredo não vai a nenhum serviço externo. |
| Pedido do segredo | Sai junto com o envio da senha, nunca num `useEffect`. | O modo estrito do React roda o efeito duas vezes, e o segundo segredo invalidaria o primeiro. |
| Erros na entrada | Só "Código incorreto." mantém a etapa entre os 401. Os outros 401 e o 403 voltam à senha, com a mensagem da API; 429 e falha de rede ficam na etapa. | A API usa 401 para tudo no código. Se a mensagem mudar lá, a tela volta à senha: incômodo, não falha de segurança. |
| Códigos de recuperação | Uma vez, só na memória da tela. Seguir exige marcar "Guardei os códigos"; até lá, fechar a página pede confirmação. | A API não os mostra de novo. |
| Permissões | Menu e botões saem de `permissoes` da sessão. | A API confere de novo em cada rota. |
| Sair | Se a API não confirmar, a tela mostra o erro e fica. | A sessão continuaria aberta. |
| Busca de lojas | Texto e página só no estado do React, nunca na URL da tela. | A busca pode ser um CPF, que ficaria no histórico do navegador. |
| Documento completo | Botão só quando o documento está mascarado (CPF). Some ao sair da tela. | Cada consulta fica auditada, e o CNPJ já aparece inteiro. |
| Ativar | Só a loja `pendente`, com confirmação. | A rota também ativaria uma suspensa: reativar é da fatia 2. |

## Limites

- **Produção:** publicar o Master só depois da fatia 3 (primeiro administrador; a semente recusa produção), com restrição de acesso na borda (Cloudflare Access ou IP) e com os cabeçalhos que a exportação estática não envia: CSP com `frame-ancestors 'none'` e `connect-src` só da API, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` e HSTS.
- **Origens da API:** `CORS_ORIGINS` é uma lista única, e as rotas do Master aceitam também a origem do painel do lojista. Um XSS no painel, aberto no navegador de alguém da equipe com sessão no Master, alcançaria essas rotas. Separar as origens antes de publicar, no máximo antes do acesso assistido (fatia 5).
- O detalhe não mostra o dono nem se o convite foi usado: a API não devolve isso.
- A busca não sobrevive a abrir uma loja e voltar, consequência de não ir para a URL.
- A busca vai para a API na query string de `GET /master/lojas`, contrato da decisão 0002. Desde esta fatia, o log de requisição da API guarda só o caminho, sem a consulta, em todas as rotas. Os logs da borda também não podem guardar a consulta.
- Os códigos de recuperação se perdem se a resposta da confirmação não chegar (queda de rede) ou se a pessoa fechar a tela depois de aceitar o aviso. O cadastro vale, e ela entra pelo aplicativo; gerar códigos novos depende da fatia 3.
- Contador diário contra força bruta do segundo fator (pendência da 0003): fatia 3.

## Próximas fatias

2. Suspender e reativar loja. 3. Equipe e primeiro administrador. 4. Problemas do outbox. 5a e 5b. Acesso assistido.
