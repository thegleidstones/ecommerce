# 0011: Painel Master (`apps/master`)

Data: 22/12/2026. Situação: **Em andamento** (etapa 7; fatias 1 e 2 feitas em 22/12/2026). Planos: `docs/planos/etapa-7-painel-master.md` e `etapa-7-fatia-2-suspender-loja.md`.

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
| Ativar | Só a loja `pendente`, com confirmação. Desde a fatia 2, a rota recusa a suspensa (409). | Reativar tem rota, permissão e evento próprios. |

## Fatia 2: suspender e reativar loja

**Decidido com o usuário em 22/12/2026:** a vitrine inteira dá 404, inclusive a página do pedido; o motivo é obrigatório, de lista fixa, e só a equipe o vê; o dono recebe e-mail na suspensão e na reativação, sem o motivo.

| Tema | Decisão | Motivo |
|---|---|---|
| Rotas | `POST /master/lojas/:id/suspender` (com `motivo`) e `/reativar`, com a permissão `lojas.suspender`, só do administrador. | Separada de `lojas.ativar`. |
| Transições | `ativa` → `suspensa` → `ativa`. A pendente dá 409 nas duas. | Ela nem está no ar. |
| Repetição | Devolve a loja como está, sem novo evento e sem trocar o motivo. A linha é travada (`FOR UPDATE`). | Idempotência. |
| Banco | `suspensa_em` e `motivo_suspensao` em `tenants` (migração `0040_suspender_loja`), preenchidas só com a loja suspensa (CHECK). `ativada_em` não muda na reativação. | |
| Motivos | `falta_pagamento`, `violacao_termos`, `suspeita_fraude`, `pedido_lojista`, `outro`. | Um texto livre poderia trazer dado pessoal. |
| Onde o motivo aparece | `tenants`, respostas do Master e `auditoria_plataforma`. Nunca em `auditoria_loja`, evento, log ou e-mail. | `GET /painel/auditoria` devolve `dados` inteiro ao lojista. |
| O que continua | Webhooks, confirmação, expiração, conciliação, estornos já pedidos, rastreio e renovação do frete. O pedido aguardando pagamento é pago ou expira no prazo normal. | O dinheiro entrou, e a suspensão é reversível. Nada disso olha o status da loja. |
| Cache | Apagado depois do commit (`host:sub:<subdominio>` e `tenant:<id>:vitrine`) e de novo pelo worker (`InvalidacaoLojaConsumidor`). | Uma leitura simultânea poderia regravar `ativa` por até 300 s. |
| Painel do lojista | Uma tela única, "Loja suspensa.", com "Sair" e "Trocar loja". | Cada página abriria com erro. |

Os e-mails ao dono estão na decisão 0010.

### Limites da fatia 2

- Com o painel fechado, o lojista não envia pedidos já pagos nem devolve dinheiro. A equipe só poderá ajudar com o acesso assistido (fatia 5).
- Os links do pedido nos e-mails ao comprador dão 404 durante a suspensão.
- Os outros avisos ao lojista, como "pedido pago", continuam saindo, com links para o painel fechado.
- Uma compra que já passou pelo guard no instante da suspensão ainda é concluída.
- Com o Redis fora do ar, a vitrine pode seguir aberta até o cache vencer (até 300 s).
- Uma leitura que comece antes da suspensão e só grave depois da limpeza do worker regrava o cache antigo: até 300 s no endereço e 60 s nas páginas.
- Suspender, reativar e suspender de novo em menos de 12 h, com o provedor de e-mail fora do ar, manda dois avisos iguais ao dono.
- O e-mail não traz contato da plataforma: não há endereço de suporte configurado.
- O papel `app` consegue ler o motivo da própria loja em `tenants`; nenhuma rota do painel ou da vitrine o devolve.
- **Deploy:** migração, depois todos os workers, depois a API e as telas. Um worker antigo ignora os eventos novos: o e-mail não sai e o cache não é limpo de novo. A migração falha se houver loja suspensa à mão, sem data e motivo.

## Limites

- **Produção:** publicar o Master só depois da fatia 3 (primeiro administrador; a semente recusa produção), com restrição de acesso na borda (Cloudflare Access ou IP) e com os cabeçalhos que a exportação estática não envia: CSP com `frame-ancestors 'none'` e `connect-src` só da API, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` e HSTS.
- **Origens da API:** `CORS_ORIGINS` é uma lista única, e as rotas do Master aceitam também a origem do painel do lojista. Um XSS no painel, aberto no navegador de alguém da equipe com sessão no Master, alcançaria essas rotas. Separar as origens antes de publicar, no máximo antes do acesso assistido (fatia 5).
- O detalhe não mostra o dono nem se o convite foi usado: a API não devolve isso.
- A busca não sobrevive a abrir uma loja e voltar, consequência de não ir para a URL.
- A busca vai para a API na query string de `GET /master/lojas`, contrato da decisão 0002. Desde esta fatia, o log de requisição da API guarda só o caminho, sem a consulta, em todas as rotas. Os logs da borda também não podem guardar a consulta.
- Os códigos de recuperação se perdem se a resposta da confirmação não chegar (queda de rede) ou se a pessoa fechar a tela depois de aceitar o aviso. O cadastro vale, e ela entra pelo aplicativo; gerar códigos novos depende da fatia 3.
- Contador diário contra força bruta do segundo fator (pendência da 0003): fatia 3.

## Próximas fatias

3. Equipe e primeiro administrador. 4. Problemas do outbox. 5a e 5b. Acesso assistido.
