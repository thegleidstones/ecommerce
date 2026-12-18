# Etapa 5, fatia 2: tela "Integrações" no painel

## Contexto
A fatia 1 (commit 7f7781c, decisão 0008) criou as integrações por loja só na API: `GET /painel/integracoes`, `PUT /painel/integracoes/pagamento/:provedor`, `POST .../testar` (202, roda no worker), `.../ativar`, `.../desativar`, todas só para o dono (`integracoes.gerir`). Hoje o lojista não consegue usá-las: só a semente liga o falso. Esta fatia põe a tela no painel (conectar, testar, ativar, desativar), preparada para o Asaas (fatia 3) entrar só acrescentando campos de credencial.

Só painel e docs: sem migração, sem rota nova, sem mudança no contrato. Copiar este plano para `docs/planos/etapa-5-fatia-2-tela-integracoes.md`.

## Contrato (só reaproveitar, `packages/contratos/src/integracoes/integracoes.ts`)
`listaIntegracoesRespostaSchema`, `integracaoRespostaSchema`, `integracaoConflitoSchema` (`conexao_nao_testada`, `em_andamento`), `provedorPagamentoSchema`, `ConectarIntegracaoCorpo`, `StatusConexao`, `AmbienteIntegracao`.

## Painel (`apps/painel/src/`)

**`lib/integracoes.ts`** (novo; chamadas tipadas e regras puras, no estilo de `lib/aparencia.ts`):
- `listarIntegracoes(api)`, `conectarIntegracao(api, provedor, corpo)` (PUT), `testarIntegracao`, `ativarIntegracao`, `desativarIntegracao` (POST), todas via `api.requisitar(..., integracaoRespostaSchema)`.
- `CREDENCIAIS_PROVEDOR: Record<ProvedorPagamentoNome, { nome, campos: [], ambientes }>` — o falso: nome "Pagamento de teste", sem campos, só `sandbox`. A fatia 3 acrescenta o Asaas aqui.
- `situacaoIntegracao(integracao | undefined)` → `'desconectada' | 'nao_testada' | 'testando' | 'falhou' | 'pronta' | 'ativa' | 'ativa_com_aviso'` (ativa com último teste `falhou`) — decide selo e botões.
- `testeConcluido(antes, agora)`: `testadaEm` mudou desde o pedido de teste (o status anterior fica até o resultado; decisão 0008).
- `mensagemErroConexao(codigo)`: `credenciais_ilegiveis` e `erro_desconhecido` com texto próprio; outro código → "Falha ao conectar (código X)".
- `mensagemConflitoIntegracao(motivo)` para os 409.

**`lib/textos.ts`**: `ROTULO_STATUS_CONEXAO`, `ROTULO_AMBIENTE_INTEGRACAO`.

**`app/(painel)/integracoes/page.tsx` + `integracoes.tsx`** (novos):
- Sem `integracoes.gerir`: aviso "Só o dono da loja gerencia integrações" (não chama a API).
- Seção "Pagamento": um cartão por provedor de `provedoresPagamento` (+ integrações existentes cujo provedor não está mais disponível, só leitura). Cada cartão: nome, selo de situação, ambiente, `credencialDica`, "Testado em" (`formatos.ts`), aviso de erro.
- Aviso no topo quando nenhuma integração está ativa: "Sua loja não aceita pagamentos" (é o 409 `pagamento_indisponivel` do checkout).
- Ações por situação: **Conectar** (formulário com os campos do provedor; o falso só confirma), **Trocar credenciais** (aviso: trocar desativa a integração e exige novo teste; `window.confirm` se ativa), **Testar conexão** → 202, depois relê o `GET` a cada 2 s por até 30 s até `testeConcluido`; passou do tempo: "O teste ainda está rodando; atualize em instantes" com botão "Atualizar". **Ativar** (só com `ok`; texto "substitui o provedor ativo" quando houver outro). **Desativar** (`window.confirm`: a loja para de aceitar pagamentos).
- Uma ação por vez (`ocupado`), resultado em `Aviso` com `aria-live`; 404 → relê a lista; 409 → `mensagemConflitoIntegracao` e relê.
- Campos de credencial (quando existirem): `type="password"`, `autoComplete="new-password"`, limpos depois de enviar; nunca em estado persistido.

**`componentes/moldura.tsx`**: item "Integrações" com `permissao: 'integracoes.gerir'`.

**`globais.css`**: o mínimo, reaproveitando `lista-cartoes`, `etiqueta`, `aviso`.

## Testes
- Unidade `apps/painel/src/lib/integracoes.spec.ts`: as 5 chamadas com `api` falso (caminho, método, corpo), `situacaoIntegracao` (todas as situações), `testeConcluido` (null→data, data igual, data nova), `mensagemErroConexao` (conhecido, desconhecido), mensagens de 409.
- Sem e2e novo (rotas inalteradas; fatia 1 cobre API, permissão e isolamento).
- `pnpm --filter @ecommerce/painel lint typecheck test build`.

## Verificação no navegador (Aurora, dono)
Subir só Postgres e Redis (skill `docker-subir-etapa`), API, worker e painel. Desativar o falso semeado → aviso "não aceita pagamentos" e checkout da loja mostra o aviso; testar (vê "testando" e depois "ok" sem recarregar); ativar de novo; com o worker parado, o teste passa do tempo e mostra "Atualizar"; gerente/operador não veem o menu e a URL direta mostra o aviso; 375 px.

## Fechamento
- `docs/decisoes/0008-integracoes-pagamentos.md`: tirar a pendência "Tela Integrações", registrar a fatia 2.
- `docs/planos/etapa-5-pagamentos-frete-fiscal.md`: fatia 2 **feita**.
- `seguranca-revisor` antes do commit; commit "Pagamentos (5, fatia 2): tela de integrações no painel"; depois `docker-parar-tudo`.
