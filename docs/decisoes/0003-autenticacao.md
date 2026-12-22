# 0003: Autenticação (Etapa 2a, API)

Data: 15/12/2026. Situação: **Decidido**. Substitui a linha "Autenticação" da decisão 0001 (Better Auth).

Login do lojista, login da equipe com segundo fator obrigatório e convite do dono, sobre o núcleo da decisão 0002. O plano e a implementação passaram pelo agente `seguranca-revisor` (sem achados de gravidade alta na implementação); os ajustes das duas revisões estão incorporados abaixo.

## Por que módulo próprio, e não Better Auth

| | Módulo próprio (escolhido) | Better Auth |
|---|---|---|
| Banco da 0002 | Funções SECURITY DEFINER e papéis mínimos, como no resto do núcleo | Precisa de um papel com CRUD genérico nas tabelas de usuário e de colunas que ele impõe |
| Dois logins (lojista e equipe) | Sessão marcada com o domínio de login, conferida pelo autenticador | Duas instâncias, com rotas genéricas expostas em cada uma |
| Acesso assistido (2b) | Mais um tipo de sessão no mesmo mecanismo | O plugin de impersonação não atende (motivo, prazo, papel na loja) |
| Pronto de fábrica | Não: verificação de e-mail e passkeys ficam para depois (a redefinição de senha veio na etapa 6, fatia 3b) | Sim |

O risco de manter código de segurança próprio é mitigado com bibliotecas consagradas (`@node-rs/argon2`, `otpauth`, `@fastify/cookie`), revisão do `seguranca-revisor` e o teste de invasão antes do lançamento comercial (seção 5).

## Decisões

| Tema | Decisão | Motivo |
|---|---|---|
| Senha | argon2id (19 MiB, 2 iterações). Senha nova com 12 a 128 caracteres, fora da lista de senhas comuns (`senhaSchema` em `packages/contratos`). E-mail inexistente é conferido contra um hash fictício. | Parâmetros mínimos do OWASP; tempo de resposta igual não revela quais e-mails têm conta. |
| Sessão | Token opaco de 32 bytes no cookie; no Redis só o SHA-256 (`auth:sessao:{domínio}:{hash}`). Token novo a cada login e ao concluir o 2FA. Lojista: 7 dias de inatividade, 30 no máximo. Equipe: 30 min e 12 h. | Sem JWT: revogar é apagar a chave. Qualquer réplica atende. |
| Revogação | `auth:versao:{domínio}:{usuário}` incrementada revoga todas as sessões do usuário (definição de senha pelo convite, redefinição pelo link e troca logado). O login relê o hash depois de criar a sessão: se a senha mudou enquanto era conferida, a sessão é encerrada e a resposta é 401. Equipe desativada perde o acesso na hora (o `GuardEquipe` confere `ativo` a cada requisição). | Sem conjunto de sessões que cresce e tem corrida. |
| Cookies | `__Host-sessao_lojista`, `__Host-sessao_equipe` e `__Host-pre2fa_equipe`: `Path=/`, sem `Domain`, `Secure`, `HttpOnly`, `SameSite=Strict`. | `__Host-` exige `Path=/` e impede que um subdomínio (vitrine) grave ou sobreponha o cookie da API. Path não separa audiência: quem separa é o domínio gravado na sessão. |
| CSRF | Guard global `GuardOrigem`: todo método que não seja GET, HEAD ou OPTIONS exige `Origin` exatamente igual a uma de `CORS_ORIGINS`; sem `Origin`, 403. | As vitrines são do mesmo site que a API e podem ter código do lojista: `SameSite` sozinho não basta. |
| Limites | No Redis (`limite:*`), com e-mail e IP só como HMAC (`CHAVE_HMAC`). Por IP: 30 tentativas de login em 15 min. Por conta: uma tentativa de cada vez (reserva no Redis, uma rajada em paralelo não escapa) e, a partir da 5ª falha, atraso crescente (1 s, 2 s, 4 s... até 5 min), sem bloqueio rígido. INCR e prazo sempre na mesma transação. A auditoria de falha roda fora do caminho da resposta (o tempo não revela se o e-mail existe). Segundo fator: 5 códigos por sessão pendente (depois ela é destruída) e 10 por usuário em 15 min. Definir senha por convite: 20 por IP. Pedir o link de redefinição: 10 por IP; usar o link: 20 por IP. | Sem bloqueio rígido, ninguém tranca a conta de outro de propósito. |
| Papel `login_lojista` | Novo papel com login, pool próprio (`LOGIN_DATABASE_URL`), só na API e só no módulo `auth-lojista` (lint). Executa `credencial_lojista_para_login`, `definir_senha_por_convite`, `solicitar_redefinicao_senha`, `redefinir_senha_por_link`, `trocar_senha_lojista`, `registrar_auth_lojista`, `lojista_por_id` e `painel_lojas_do_usuario` (estas duas para `GET /painel/auth/sessao`). Nenhum papel da aplicação lê `credenciais_lojista` direto. | O `app` (worker e todo o código de loja) não chega aos hashes nem ao e-mail e às lojas de outros usuários. Uma injeção de SQL fora do login não os extrai. |
| Segundo fator da equipe | TOTP (SHA-1, 6 dígitos, 30 s, tolerância de um período). `totp_ultimo_passo` aceita só passo maior, com UPDATE condicional: o mesmo código não vale duas vezes. 10 códigos de recuperação de uso único (HMAC no banco, com subchave HKDF própria, separada da dos limites); gerar novos apaga os anteriores. | Replay e vazamento da tabela não bastam para entrar. |
| Primeiro cadastro do TOTP | Só com a senha conferida **e** `cadastro_2fa_liberado` (definido por um administrador; a semente libera os usuários de exemplo). O cadastro apaga a liberação; recadastro fica para depois e exigirá o segundo fator atual. | Quem roubou só a senha não cadastra o próprio aplicativo. |
| Segredo do TOTP | AES-256-GCM pela interface `CofreSegredos` (`CHAVE_SEGREDOS` = `v1:<32 bytes base64>`), com o usuário como dado associado (AAD) e a versão da chave no texto guardado. | Não dá para trocar o texto cifrado entre usuários; a chave pode rodar. Troca pelo KMS quando a nuvem for decidida. |
| Convite do dono | O cadastro de loja exige o dono (nome e e-mail). Dono sem senha recebe por e-mail um link de uso único (72 h; desde a etapa 6, fatia 3a, decisão 0010), que o Master não vê, com o token depois de `#` (não chega a servidores nem a logs). Só o SHA-256 vai para o banco. Dono que já tem senha só ganha o vínculo: o convite nunca troca senha existente (a função recusa). E-mail que existe sem senha (convite pendente em outra loja) é recusado com 409: um convite desta loja daria acesso também àquela. Um convite aberto por usuário em cada loja; "novo convite" revoga o anterior. Uso registrado (`convite.usado`, com IP) na auditoria da plataforma. | O link vai direto ao dono. Ver as exceções em "Riscos aceitos". |
| Redefinir a senha (etapa 6, fatia 3b) | Link por e-mail, de uso único, com 1 hora de validade. Só para quem já tem senha e é membro de alguma loja; os outros usam o convite. `POST /painel/auth/esqueci-senha` responde sempre 204, nunca antes de 500 ms, e a função do banco não devolve nada. No máximo 3 links abertos por usuário por hora, em silêncio. Um link novo não invalida os anteriores; usar um invalida todos. A troca revoga as sessões, tira a conta do atraso de login e gera um e-mail de aviso. | A resposta não revela contas, e quem pede links em nome de outra pessoa não a impede de entrar. Usados e revogados não contam no teto: se outra pessoa trocou a senha, o dono ainda consegue pedir um link. |
| Trocar a senha logado (etapa 6, fatia 3b) | `POST /painel/auth/trocar-senha`, para todos os papéis, com a senha atual. Tem os mesmos limites do login (IP, uma tentativa de cada vez e atraso por conta). Senha atual errada: 400 no campo `senhaAtual`, nunca 401. `trocar_senha_lojista` só troca se o hash ainda é o que a API conferiu. A troca revoga todas as sessões, e este navegador ganha uma nova. | Uma sessão roubada não serve para adivinhar a senha. No painel, 401 leva à tela de entrada. |
| Tabela `redefinicoes_senha` | Global, só com o SHA-256 do token (HMAC do id, com subchave própria da `CHAVE_SEGREDOS`). Nenhum papel da aplicação a acessa: só o `resolvedor_acesso`, por coluna, nas funções. Ele também passou a trocar `hash_senha` e a gravar no outbox, só os eventos `senha.redefinicao_solicitada` e `senha.alterada`. | A senha é do usuário, não de uma loja. O evento leva a loja de menor id entre as do usuário, porque todo job carrega uma loja. |
| Chaves | `CHAVE_SEGREDOS` e `CHAVE_HMAC` obrigatórias na API; com `NODE_ENV=production` as chaves dos exemplos são recusadas, e o compose de aplicações exige as duas em `infra/.env`. | Uma chave pública do repositório nunca protege dado real. |
| Rotas só de sessão | `@SessaoLojista()` (lista as lojas do usuário, sem `x-loja`) e `@SessaoEquipe()` (usuário ativo, sem permissão de papel; lido só do método, nunca da classe). | Dados da própria sessão não dependem de loja nem de papel. |
| Redis global | `chaveRedisGlobal` aceita só os namespaces `auth` e `limite`. | Exceção à regra "toda chave carrega a loja": sessões e limites não são dado de loja. |
| Auditoria | `auth.entrou`, `auth.falhou`, `auth.saiu`, `auth.senha_conferida`, `auth.2fa_cadastrado`, `auth.codigo_recuperacao_usado`, `convite.usado`, `senha.redefinicao_solicitada`, `senha.alterada` na `auditoria_plataforma`; `convite.criado` na `auditoria_loja`. Só identificadores, nunca e-mail, senha, token ou código. | Seção 5 e LGPD. |

## Rotas

- Lojista: `POST /painel/auth/entrar`, `POST /painel/auth/sair`, `GET /painel/auth/sessao`, `POST /painel/auth/definir-senha`, `POST /painel/auth/esqueci-senha`, `POST /painel/auth/redefinir-senha`, `POST /painel/auth/trocar-senha`.
- Equipe: `POST /master/auth/entrar`, `POST /master/auth/segundo-fator`, `POST /master/auth/segundo-fator/cadastro`, `POST /master/auth/segundo-fator/confirmar`, `POST /master/auth/sair`, `GET /master/auth/sessao`.
- Master: `POST /master/lojas` passa a exigir o dono e devolve `convite` (só o vencimento); novo `POST /master/lojas/:id/convite` (`lojas.convidar_dono`, só administrador).

## Atualizar um banco local

O `01-papeis.sh` só roda na primeira subida do volume e agora cria o papel `login_lojista`. Recriar (`docker compose down -v && docker compose up -d` em `infra/`, apaga os dados locais) ou, como superusuário: `CREATE ROLE login_lojista LOGIN ... PASSWORD 'login_lojista_dev'`, `GRANT CONNECT` no banco e `USAGE` no schema. Depois `db:migrate` e `db:seed` (com `LOGIN_DATABASE_URL`). Senha dos usuários de exemplo: `desenvolvimento-local`.

## Riscos aceitos e pendências

- **Master conhece o link do convite: resolvido em 22/12/2026** (etapa 6, fatia 3a). O link vai só para o e-mail do dono. Quem tem a `CHAVE_SEGREDOS` e lê os ids dos convites consegue derivar o token, e quem tem acesso à conta do Resend pode ver o corpo do e-mail enviado, com o link (risco aceito; ver `docs/integracoes/resend.md`).
- **`app` não lê e-mail de usuário:** o worker lê o do dono convidado só pela função `convite_para_envio`, com o papel `sistema`.
- **Vitrines no mesmo site da API:** recomendado servir as lojas num domínio registrável separado (ou incluí-lo na Public Suffix List) antes do lançamento comercial. Registrar a decisão na seção 7.
- **Cookies `Secure` em `*.localhost`:** confirmar no navegador, via Caddy, que `painel.localhost` → `api.localhost` aceita os cookies `__Host-` sem HTTPS. Se não, usar HTTPS local ou domínio `.test`.
- **Força bruta lenta do TOTP:** o teto é de 10 códigos por 15 min, sem limite acumulado (cerca de 0,3% de acerto por dia para quem já tem a senha). Entrar com contador diário por usuário, alerta e bloqueio que só um administrador desfaz, junto com as telas da equipe.
- **IPv6 nos tetos por IP:** os do login e da senha usam o endereço inteiro, e quem tem uma rede /64 troca de endereço a cada pedido. Normalizar para /64, como nos webhooks. Na redefinição, o teto por conta continua valendo.
- **Senha atual errada na troca logado:** vai para a auditoria como `auth.falhou`, igual a um erro de login. Separar o motivo ajudaria a reconhecer uma sessão roubada.
- **Links de redefinição não são apagados:** as linhas vencidas ficam no banco, ligadas ao usuário. Apagar as antigas numa tarefa do worker (LGPD, minimização).
- **Ainda não feitos:** verificação de e-mail, liberação do cadastro do 2FA e recadastro pelo Master (telas da equipe), troca de senha da equipe.
