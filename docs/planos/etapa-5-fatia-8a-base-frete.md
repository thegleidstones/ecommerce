# Etapa 5, fatia 8a: base do frete (Melhor Envio)

## Contexto
O único frete é o falso e global (`PROVEDOR_FRETE=fixo-falso`), que a produção recusa. A 8a cria a base na API: frete como integração por loja, conexão OAuth com o Melhor Envio, renovação dos tokens e dados de envio da loja. Cotação real, etiqueta e telas ficam nas fatias 8b a 8e. Plano geral, revisado em 21/12/2026: `etapa-5-frete-melhor-envio.md`.

**Situação:** **feita em 21/12/2026**. Decisão em `docs/decisoes/0009-frete.md`; integração em `docs/integracoes/melhor-envio.md`. Nada rodou contra o Melhor Envio real.

## Ajustes ao plano geral (achados no código)
1. **`PAINEL_URL` já existe:** uso ela no lugar de criar `PAINEL_URL_PUBLICA`. Passa a ir também ao worker, porque a documentação marca `redirect_uri` como obrigatório também na renovação.
2. **O checkout muda já na 8a.** Sem o provedor global, ele lê a integração da loja. Sem frete ativo: 409 `frete_indisponivel` (o plano geral punha isso na 8c). A loja ganha só o texto do aviso.
3. **O Melhor Envio conecta e testa, mas ainda não ativa.** Sem cotação até a 8c, ativá-lo quebraria o checkout. `ativar` responde 409 `cotacao_indisponivel`; a 8c remove a trava.
4. **O painel precisa de um ajuste pequeno.** A tela procura a integração só por `provedor`; com `falso` nas duas categorias, mostraria o teste do frete no cartão de pagamento. As buscas passam a filtrar por `categoria`.
5. **Teto de testes por categoria:** hoje a chave é só o provedor, e os dois `falso` dividiriam o limite.
6. **Dados de envio só para o dono** (`integracoes.gerir`): têm documento e definem o valor de contingência.
7. **Autorizar de novo desativa a integração** e pede novo teste, como já ocorre ao trocar a chave do Asaas (decisão 0008). A renovação automática não desativa.

## 0. Antes do código
- Copiar o plano geral para `docs/planos/etapa-5-frete-melhor-envio.md`.
- Atualizar situação e roteiro em `docs/planos/etapa-5-pagamentos-frete-fiscal.md`.
- Gravar este plano em `docs/planos/etapa-5-fatia-8a-base-frete.md`.
- Skill `docker-subir-etapa`: só `redis` (o Postgres dos e2e vem do Testcontainers).

## 1. Contrato (`packages/contratos`)
- `integracoes/integracoes.ts`:
  - `categoriaIntegracaoSchema` com `frete`; `provedorFreteSchema` = `falso` | `melhor_envio`.
  - `integracaoRespostaSchema` vira união por `categoria`; `metodos` e `metodosSuportados` só em `pagamento`. Exportar também os dois ramos, para as rotas e a tela de pagamento.
  - A lista ganha `provedoresFrete`.
  - `conectarFreteSchema` (só `falso`), `autorizarFreteSchema` (`ambiente`), resposta `{ url }` e `concluirAutorizacaoFreteSchema` (`code`, `state`, com tamanho máximo).
  - Conflito `cotacao_indisponivel`.
- Novo `frete/frete.ts`: `freteLojaSchema` com `remetente` (reusa `documentoSchema`, `telefoneSchema` e `enderecoEntregaSchema`) e `contingencia` (`{ valorCentavos, prazoDias } | null`).
- `pedidos/checkout.ts`: conflito `frete_indisponivel`.

## 2. Banco (migração `0025_frete_base`, skill `nova-tabela-multitenant`)
- `integracoes_loja`: CHECK de categoria com `frete`; CHECK de provedor por categoria; coluna `credencial_expira_em`, com `GRANT UPDATE` ao `app`.
- `frete_loja`: `tenant_id` como chave primária, colunas do remetente, `endereco` em jsonb, contingência com CHECK "os dois ou nenhum". RLS forçada, só `app`, sem DELETE, trigger de `updated_at`.
- `integracoes_a_renovar(p_limite)`: SECURITY DEFINER do `varredor_pedidos`, no padrão de `lojas_a_conciliar` (`0024`). Devolve `(tenant_id, integracao_id)` com vencimento em menos de 10 dias e sem `reautorizar`. O papel recebe SELECT só nas colunas usadas, nunca em `credenciais_cifradas`.
- Semente: frete `falso` ativo na Aurora e na Brisa.

## 3. API
**Integrações** (`modules/integracoes/`)
- `IntegracoesService` recebe a categoria como parâmetro e escolhe o registro de fábricas. Comportamento de pagamento igual.
- Rotas `painel/integracoes/frete/:provedor`: PUT (só o falso), `testar`, `ativar`, `desativar`.
- Classe base `ErroProvedorIntegracao`, herdada por `ErroProvedorPagamento` e `ErroProvedorFrete`; `TesteConexaoConsumidor` aceita as duas categorias.
- `AusenciaIntegracao` continua só para pagamento.

**Frete** (`modules/frete/`)
- `FabricasFrete` e `ResolvedorProvedorFrete`, espelhando os de pagamento. `FreteFixoFalso` vira fábrica. `ProvedorFrete` ganha `testarConexao`; a assinatura de `cotar` só muda na 8c.
- `melhor-envio/cliente-melhor-envio.ts`, no padrão de `asaas/cliente-asaas.ts` (reusa `lerComTeto`): timeout, `redirect: 'error'`, Zod, erros sem `cause`, `User-Agent` com o contato da plataforma.
- `testarConexao`: uma cotação com CEPs fixos. Usa a permissão de que precisamos e não traz dado pessoal, ao contrário de `GET /me`.
- `GET` e `PUT painel/frete`: dados de envio. A auditoria leva só nomes de campos.

**Checkout** (`vitrine/checkout.service.ts`): troca `PROVEDOR_FRETE` pelo resolvedor, na cotação e na criação. A conferência do frete ativo fica junto da de pagamento, antes dos tetos.

## 4. OAuth
1. `POST .../melhor_envio/autorizar`: `state` de 32 bytes, guardado no Redis só como SHA-256, em `tenant:{loja}:frete-oauth:{hash}`, por 10 min, com usuário e ambiente. Devolve a URL.
2. `POST .../melhor_envio/concluir`: `GETDEL` do `state` (uso único), confere o usuário, troca o código fora de transação e grava os tokens cifrados com `nao_testada` e `credencial_expira_em`. `state` inválido: 400 `autorizacao_invalida`.
3. Teto próprio por loja nas duas rotas.
4. Retorno: `${PAINEL_URL}/integracoes/melhor-envio/retorno` (a página é da 8b).
5. Permissões: `shipping-calculate`, `cart-read`, `cart-write`, `shipping-checkout`, `shipping-generate`, `shipping-print`, `shipping-cancel`, `shipping-tracking`, `orders-read`.

## 5. Renovação (worker)
- `tarefas-renovacao.ts` no padrão de `tarefas-conciliacao.ts`, com fila própria e um job por integração. `RENOVACAO_FRETE_LIGADA` e `RENOVACAO_FRETE_CRON` (03:00).
- Trava por loja no Redis. Só grava se `credenciais_cifradas` ainda for a lida: um teste no meio não perde o token novo, e uma reautorização no meio não é sobrescrita.
- **Recusa do `refresh_token`:** `falhou` com `reautorizar`, sem desativar.
- **Recusa do aplicativo (`invalid_client`):** erro da plataforma. Vai para o log e a fila repete; nenhuma loja é marcada.
- Timeout, 429 e 5xx: a fila repete.

## 6. Configuração
- `MELHOR_ENVIO_URL_SANDBOX` e `_PRODUCAO` (padrões oficiais, https em produção), `_CLIENT_ID_*`, `_CLIENT_SECRET_*`, `_CONTATO`, `_TIMEOUT_MS` (3000).
- Sem as credenciais de um ambiente, ele fica indisponível; sem nenhuma, o Melhor Envio não aparece. A API sobe do mesmo jeito. Sandbox não vale em produção.
- Remover `PROVEDOR_FRETE` (configuração, `.env.example`, compose e testes). `FRETE_FIXO_CENTAVOS` fica.
- `redact`: `accessToken`, `refreshToken`, `refresh_token`, `code`, `state`, `client_secret`, os secrets da configuração e `remetente`.

## 7. Loja e painel (mínimo)
- `apps/loja/src/lib/checkout.ts`: aviso `frete_indisponivel`. A cotação com 409 já mostra "Não foi possível calcular o frete".
- `apps/painel/src/lib/integracoes.ts` e `integracoes.tsx`: tipos do ramo de pagamento, buscas por categoria e textos dos conflitos. Sem seção de frete.

## Verificação
1. **Unitários:** contrato, cliente (timeout, 401, 429, 5xx, corpo grande, erro sem segredo), fábricas, resolvedor, configuração, logger e a tela com `falso` nas duas categorias.
2. **e2e** com `test/apoio/melhor-envio-falso.ts` (novo, no padrão de `asaas-falso.ts`):
   - `state` de outra loja, de outro usuário, repetido e vencido;
   - tokens nunca em resposta, evento, auditoria ou log;
   - renovação: duas réplicas chamam o provedor uma vez; `reautorizar`; `invalid_client` não marca a loja; reautorização no meio;
   - gerente recebe 403; dados de envio e integração isolados entre lojas;
   - checkout sem frete ativo: 409.
3. **e2e existentes:** matriz de `isolamento/banco`; `integracoes` e `asaas` criam lojas novas e passam a ligar o frete falso por um apoio comum.
4. `pnpm turbo run lint typecheck test build` filtrado e `pnpm format:check`.
5. Navegador: checkout da Aurora e tela Integrações com a semente nova (sobe também `postgres`).
6. Agente `seguranca-revisor` → correções → **commit local, sem push** → skill `docker-parar-tudo`.

**Documentação:** `docs/integracoes/melhor-envio.md`, decisão `0009-frete.md` (com a exceção da troca síncrona do código), linha "Frete" da 0008 e linha de frete da 0006.

## Fica sem verificar
Nada roda contra o Melhor Envio real: depende da sua conta e do aplicativo no sandbox. A conferir lá:
- se o `refresh_token` muda a cada renovação (se mudar, uma resposta perdida obriga o lojista a reautorizar);
- os códigos de erro da recusa;
- se o sandbox aceita URL de retorno em `http://localhost`.

Até a 8b, conectar o frete só é possível pela API ou pela semente. Lojas locais fora da semente ficam sem checkout até lá.
