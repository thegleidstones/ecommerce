# Etapa 5, fatia 8b: frete no painel (Melhor Envio)

## Contexto
A 8a (commit `e501331`, decisão 0009) criou o frete por loja, mas só na API: OAuth, teste, renovação e dados de envio. O lojista ainda não tem tela para nada disso, e o Melhor Envio volta para uma página que não existe (`/integracoes/melhor-envio/retorno`). A 8b entrega:
1. a seção Frete em Integrações e a página de retorno do OAuth;
2. o formulário "Dados de envio" (remetente e contingência);
3. a ação **Desconectar**, pendência da 8a: hoje `desativar` mantém guardados e renovados tokens que permitem comprar etiqueta;
4. a exigência de remetente preenchido para ativar o Melhor Envio.

Sem migração: os `GRANT UPDATE` atuais já cobrem as colunas usadas. Plano geral: `docs/planos/etapa-5-frete-melhor-envio.md`.

## Decisões deste plano (corrija aqui se discordar)
| Tema | Decisão | Motivo |
|---|---|---|
| Desconectar | Mantém a linha e zera credencial, vencimento, dica, teste e `ativa`. A tela a mostra como "Não conectada" (`configurada: false`). | A tabela não permite DELETE. |
| Alcance | Só o Melhor Envio. | O falso não tem credencial. No Asaas, apagar o token quebraria o webhook de cobranças antigas. |
| Lojas suspensas | A renovação **continua**. Reavaliar com a rota de suspensão do Master, que ainda não existe. | A suspensão é reversível; parar faria a autorização vencer. |
| Ativar o Melhor Envio | Continua bloqueado até a 8c. O cartão explica isso no lugar do botão "Ativar". | Um botão que sempre responde 409 confunde. |
| Página de retorno | Fora do grupo `(painel)`: limpa a URL **antes** de carregar a sessão. | Dentro do grupo, `code` e `state` ficariam na URL até a sessão responder. |

## 0. Antes do código
- Copiar este plano para `docs/planos/etapa-5-fatia-8b-painel-frete.md` (a sessão de planejamento, em modo de plano, só podia escrever o arquivo do plano).
- Em `docs/planos/etapa-5-frete-melhor-envio.md`, apontar a seção da 8b para o plano detalhado.
- Skill `docker-subir-etapa`: `redis` para os e2e; `postgres` só para o navegador.
- Ler os guias em `apps/painel/node_modules/next/dist/docs/` (exigência do `AGENTS.md`).

## 1. Contrato (`packages/contratos/src/integracoes/integracoes.ts`)
`integracaoConflitoSchema` ganha `remetente_incompleto`. O TypeScript aponta os dois mapas de mensagens, na API e no painel.

## 2. API (`apps/api/src/modules/`)
**`integracoes/integracoes.service.ts`**
- `desconectar(categoria, provedor)`, com `travar` e `auditar` existentes:
  - grava `credenciaisCifradas`, `credencialExpiraEm`, `credencialDica`, `erroCodigo` e `testadaEm` nulos, `ativa: false` e `nao_testada`;
  - audita `integracao.desconectada`, sem segredo;
  - é idempotente e responde 404 sem linha;
  - não depende da fábrica: funciona mesmo se o ambiente perdeu as variáveis.
- `testar`: sem credencial em provedor que a exige, 404.
- `ativar`, nesta ordem: `conexao_nao_testada` → `remetente_incompleto` → `cotacao_indisponivel`. O remetente é conferido na mesma transação, pela existência da linha em `frete_loja` (o PUT só grava completo).

**`frete/fabricas-frete.ts`**: propriedade `exigeRemetente` (Melhor Envio `true`, falso `false`).

**`integracoes/integracoes.controller.ts`**: `POST frete/melhor_envio/desconectar`, com `integracoes.gerir`, 200 e `no-store`.

A renovação em andamento já está coberta: `RenovacaoFreteService.gravar` só escreve se a credencial ainda é a lida.

## 3. Painel (`apps/painel/src/`)
**`lib/integracoes.ts`**
- `testar`, `ativar`, `desativar` e `conectar` recebem a categoria. Novos: `autorizarFrete`, `concluirAutorizacaoFrete`, `desconectarFrete` e `integracoesDeFrete`.
- Descrições por categoria (`falso` existe nas duas) e `nomeProvedor(categoria, provedor)`.
- `situacaoIntegracao`: `configurada: false` vira `desconectada`.
- Erros de frete com texto próprio: `reautorizar`, `aplicativo_recusado` e `credenciais_invalidas` (o texto atual fala em "chave").

**`lib/frete.ts`** (novo): `lerDadosEnvio`, `salvarDadosEnvio` e a conversão entre resposta e formulário.

**`app/(painel)/integracoes/`**
- `integracoes.tsx` fica com o estado e as ações. `ocupado`, `teste` e formulário aberto passam a usar **categoria + provedor**; senão, testar o frete falso marcaria também o cartão de pagamento.
- `cartao-integracao.tsx` (novo): recebe `CartaoIntegracao` e os formulários que hoje estão no arquivo de 650 linhas. Pagamento não muda.
- Aviso no topo sem frete ativo: "Sua loja não calcula o frete", porque o checkout responde 409.
- Cartão do Melhor Envio:
  - **Conectar:** escolhe o ambiente, chama `autorizar` e segue com `window.location.assign`, na mesma aba (a loja escolhida fica no `sessionStorage`).
  - **Conectar de novo:** se ativa, confirma antes, porque desativa. Com `reautorizar`, é a ação principal e "Testar conexão" some.
  - **Desconectar:** `window.confirm`. Também aparece no cartão só de leitura, se ainda houver credencial.
  - Com teste `ok`: pede os dados de envio, se faltarem, e avisa que a ativação chega com a cotação.
- `dados-envio.tsx` (novo): `react-hook-form` + `freteLojaSchema`, `Campo`, `EntradaDinheiro`, `UFS` e `aplicarProblemasDaApi`, no padrão de `produtos/editar/secao-basico.tsx`.
  - Contingência atrás de uma caixa; desmarcada, envia `null`. O texto explica que, sem ela, o checkout pede nova tentativa.
  - Complemento e inscrição estadual vazios não são enviados.
  - Falha ao carregar aparece só nesta seção, com "Tentar de novo", e não abre formulário vazio por cima de dados salvos.

**`app/integracoes/melhor-envio/retorno/`** (novo: `page.tsx` e `retorno.tsx`)
1. Ao montar, lê `code`, `state` e `error` e chama `history.replaceState`. Os valores ficam só em memória. A página usa `referrer: 'no-referrer'`.
2. Depois monta a `Moldura` (sessão e loja) e chama `concluir` **uma vez**: o `state` é de uso único, e o StrictMode roda os efeitos duas vezes em desenvolvimento.
3. Desfechos: conectado ("Agora teste a conexão"), autorização recusada pelo lojista, link incompleto, 400, 503 e papel sem permissão. Todos com link para Integrações. O valor de `error` nunca é exibido.

**`globais.css`**: só o mínimo, reaproveitando `secao`, `cartoes` e `grade-campos`.

## 4. Testes
**e2e** (`apps/api/test/frete/melhor-envio.e2e.spec.ts`)
- Desconectar: apaga credencial e vencimento, sai de `integracoes_a_renovar`, audita sem segredo, repete sem efeito, testar depois dá 404 e conectar de novo funciona.
- Desconectar durante a renovação: resultado `substituida`, sem token gravado.
- Desconectar na loja A não muda a B; o gerente recebe 403 (entra na lista existente).
- Ativar: sem remetente, `remetente_incompleto`; com ele, `cotacao_indisponivel`. Ajusta o teste da linha 348. O falso ativa sem remetente.

**Unidade no painel** (`integracoes.spec.ts` e `frete.spec.ts`): caminhos por categoria, o falso nas duas sem mistura, situação desconectada, textos novos, conversão do formulário com e sem contingência, e leitura dos parâmetros do retorno (função pura).

## 5. Verificação
1. `pnpm turbo run lint typecheck test build` filtrado em contratos, api e painel; `pnpm format:check`; e2e de `frete` e `integracoes`.
2. Navegador, com API, worker e painel, também a 375 px:
   - um servidor falso temporário, fora do repositório, faz o papel do Melhor Envio (o dos testes não tem a página de autorização). As variáveis `MELHOR_ENVIO_*` ficam só nessa execução;
   - conectar, voltar, conferir a URL limpa, testar, salvar os dados, desconectar;
   - recusar a autorização e recarregar a página de retorno;
   - frete falso: desativar mostra o aviso; ativar de novo volta ao normal;
   - gerente não acessa; o cartão do Asaas segue igual.
3. Agente `seguranca-revisor` → correções → commit local "Frete (5, fatia 8b): frete no painel", sem push → skill `docker-parar-tudo`.

**Documentação:** `0009-frete.md` (seção da 8b; fecha a pendência "Desconectar"), `docs/integracoes/melhor-envio.md` e situação em `etapa-5-pagamentos-frete-fiscal.md`.

## Fica sem verificar
Nada roda contra o Melhor Envio real: faltam a conta e o aplicativo no sandbox, que dependem de você. A 8b não espera por isso. A conferir lá:
- se aceita retorno em `http://localhost:3001`;
- o que volta na URL quando o lojista recusa;
- se há como revogar a autorização do lado deles. Desconectar apaga os tokens **aqui**, e a tela não promete mais que isso.

## Fora do escopo
Cotação real e liberar a ativação (8c), etiqueta (8d), rastreio (8e), busca de endereço pelo CEP e desconectar o Asaas.

## Como executar (sessão nova, depois do `/clear`)
```
Implemente a etapa 5, fatia 8b, seguindo o plano em C:\Users\gleid\.claude\plans\planejar-proxima-fatia-eager-wigderson-of-b997e376-1988-4375-b312-34504c3296e3.md
```
