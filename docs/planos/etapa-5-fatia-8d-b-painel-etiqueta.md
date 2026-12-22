# Etapa 5, fatia 8d-b: etiqueta no painel

## Contexto
A 8d-a (commit 21d9d08) entregou na API e no worker a compra, a geração, a impressão e o cancelamento da etiqueta do Melhor Envio: rotas `POST /painel/pedidos/:id/envio` (202), `/envio/opcoes`, `/envio/impressao` e `/envio/cancelar` (202), com a permissão `envios.gerir` (dono e gerente), e o detalhe do pedido já devolve `envio` e `podeGerirEnvio`. Falta a tela: hoje o lojista não tem como usar nada disso. A 8d-b é **só o painel** (e um script de demonstração local); contrato, banco e API não mudam. Base: `docs/planos/etapa-5-fatia-8d-etiqueta.md` (seção 8d-b) e `packages/contratos/src/envios/envios.ts`.

**Decidido com o usuário em 21/12/2026:** verificação no navegador com um **script de demonstração** que sobe o servidor falso do Melhor Envio fora dos testes e deixa a Aurora conectar a ele pelo próprio painel.

## Painel

### `apps/painel/src/lib/envios.ts` (+ `envios.spec.ts`), no molde de `lib/estornos.ts`
Chamadas tipadas (com `encodeURIComponent` no id):
- `comprarEnvio(api, pedidoId, corpo: CompraEnvioEntrada) → EnvioPainel` (POST, 202)
- `opcoesEnvio(api, pedidoId) → OpcoesEnvioResposta`
- `imprimirEnvio(api, pedidoId) → ImpressaoEnvioResposta`
- `cancelarEnvio(api, pedidoId) → EnvioPainel` (POST, 202)

Regras puras (testadas):
- `ROTULO_ESTADO_ENVIO` / `CLASSE_ESTADO_ENVIO` (todos os 9 estados, `Record` para o TypeScript cobrar) e `ROTULO_ESTADO_ETIQUETA`.
- `acoesEnvio(envio, podeGerirEnvio, podeGerir)` → `{ comprar, tentarDeNovo, imprimir, cancelar }`: comprar com envio nulo ou `cancelado`; tentar de novo com `falhou`; imprimir com `gerado`; cancelar com `comprado` ou `gerado`. Tudo falso sem `envios.gerir`; comprar/tentar exige também `podeGerirEnvio`.
- `envioTerminou(antes, agora)`: saiu de `solicitado` ou `cancelamento_solicitado`.
- `mensagemErroEnvio(codigo)`: textos para os códigos que a API grava (`saldo_insuficiente` → "Saldo insuficiente na carteira do Melhor Envio. Recarregue a carteira e tente de novo."; `cancelamento_recusado` (etiqueta já postada); `sem_confirmacao`, `compra_/geracao_/cancelamento_nao_confirmado`; `credenciais_invalidas`/`reautorizar` → reconectar em Integrações; `remetente_incompleto` → dados de envio; `medidas_incompletas`; `servico_invalido`; `provedor_indisponivel`; `limite_provedor`; `etiqueta_cancelada`; `volume_sem_produtos`; `requisicao_recusada`; `resposta_invalida`); desconhecido → "Falha na etiqueta (código X)." Nunca texto do provedor.
- `mensagemConflitoEnvio(corpo)`: os 10 motivos de `envioConflitoSchema` (`Record`), corpo fora do esperado → genérica.
- `validarChaveNfe(texto)`: usa `chaveNfeSchema` do contrato para o erro do campo.

### Seção "Envio": novo `apps/painel/src/app/(painel)/pedidos/detalhe/envio.tsx`
O `detalhe-pedido.tsx` já tem 476 linhas; a seção vai em arquivo próprio e o `DetalhePedido` continua dono do estado (`ocupado`, `resultado`, `vigente`) e das chamadas, como no estorno.
- **Quando aparece:** `envio` existe ou `podeGerirEnvio`. Fica entre "Pagamento" e "Cliente e entrega".
- **Exibição:** selo do estado; serviço (`nome · transportadora`); documento ("NF-e terminada em 1234" ou "Declaração de conteúdo"); pedido em; lista por volume ("Volume 1 de 2", estado, rastreio e protocolo quando houver). `falhou`, ou `erroCodigo` presente com outro estado (cancelamento recusado), mostra `Aviso` com `mensagemErroEnvio`.
- **Sem `envios.gerir` com `podeGerirEnvio`:** "Só o dono ou o gerente compram etiquetas."
- **Comprar / Tentar de novo:** formulário com rádio do documento (Declaração de conteúdo | NF-e) e, na NF-e, campo da chave (`inputMode="numeric"`, erro no campo pelo contrato). Linha fixa: "Qual documento usar é decisão fiscal da loja: confirme com o seu contador." e "O valor sai do saldo da sua carteira no Melhor Envio." Envia sem `servicoId`.
  - 409 `servico_obrigatorio` ou `servico_indisponivel`: carrega `opcoes` e mostra a escolha do serviço (rádios com nome, transportadora, prazo e preço) e a diferença: "O comprador pagou R$ X de frete; esta etiqueta custa R$ Y." O segundo envio leva o `servicoId`. Lista vazia: "Nenhuma transportadora atende este CEP agora." 503 `frete_indisponivel`: mensagem própria.
- **Depois do 202:** troca o envio pelo devolvido e relê o detalhe a cada 3 s por até 60 s até `envioTerminou` (mesmo laço de `aguardarEstorno`; extrair um `aguardar(de, terminou)` comum se ficar simples). Desfecho: "Etiqueta pronta para imprimir." / falha com a mensagem / "em andamento, atualize mais tarde". 409 → `mensagemConflitoEnvio` e recarrega.
- **Imprimir:** abre a aba **no clique** (`window.open('', '_blank')`, depois `aba.opener = null`), pede a URL e faz `aba.location.replace(url)`; erro fecha a aba e mostra a mensagem. Assim o bloqueador de janelas não barra. A URL não é guardada.
- **Cancelar etiqueta:** confirmação em dois passos ("Cancelar as etiquetas? Etiqueta já postada não cancela. Pelo Melhor Envio, o valor volta à carteira em até 12 h."), depois 202 e a mesma releitura.
- Botões travados enquanto `ocupado`; a troca de loja ou pedido para a releitura (`vigente`, já existe).
- Mobile-first: cartões e `.linha` existentes; sem CSS novo, salvo se a lista de volumes precisar.

## Demonstração local (API, só desenvolvimento)
- `apps/api/test/apoio/melhor-envio-falso.ts`:
  - `iniciar(porta = 0)`.
  - `GET /oauth/authorize`: responde 302 para `redirect_uri?code=<autorizar()>&state=<state>` (o lojista "autoriza" sem tela). Só a demonstração usa.
  - `GET /imprimir/:id`: página HTML simples "Etiqueta de demonstração" (hoje a URL de impressão não responde nada útil).
- Novo `apps/api/test/apoio/demonstracao-melhor-envio.ts`: sobe o falso em `DEMO_MELHOR_ENVIO_PORTA` (padrão 3998) e escreve no terminal as variáveis do `apps/api/.env` (`MELHOR_ENVIO_URL_SANDBOX`, `MELHOR_ENVIO_CLIENT_ID_SANDBOX`/`SECRET` de `APLICATIVO_FALSO`, `MELHOR_ENVIO_CONTATO`). Fica em `test/`, fora do build. Rodar com o Node direto (tipos removidos; o falso usa propriedade no construtor, então pode precisar de `--experimental-transform-types`: conferir ao implementar e, se não der, compilar com o `@swc/core` já instalado). Script `demo:melhor-envio` no `package.json` da API.
- Registrar o uso em `docs/integracoes/melhor-envio.md` (linha "Falso") e no `apps/painel/CLAUDE.md` se houver seção de desenvolvimento.

## Testes
- `apps/painel/src/lib/envios.spec.ts`: ações por estado e permissão, `envioTerminou`, as duas mensagens (código conhecido, desconhecido, corpo inválido), validação da chave.
- e2e da API: nada muda; rodar `envios.e2e.spec.ts` uma vez para garantir que mexer no falso não quebrou.

## Documentação
`docs/planos/etapa-5-fatia-8d-etiqueta.md` (8d-b feita, apontando para este plano), `docs/planos/etapa-5-fatia-8d-b-painel-etiqueta.md` (este plano), `docs/decisoes/0009-frete.md` (linha da 8d-b), `docs/planos/etapa-5-frete-melhor-envio.md` (8d feita; próxima 8e) e o roteiro `etapa-5-pagamentos-frete-fiscal.md`.

## Verificação
1. Skill `docker-subir-etapa`: `postgres` e `redis` (navegador e e2e).
2. `pnpm --filter @ecommerce/painel test`, `pnpm --filter @ecommerce/api test:e2e -- test/frete/envios.e2e.spec.ts`.
3. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
4. Navegador (API 3000, worker, painel 3001, `db:migrate`, semente, `demo:melhor-envio` e o `.env` apontando para ele), também a 375 px:
   - Aurora como dono: preencher dados de envio, conectar o Melhor Envio (sandbox) pelo botão, testar e ativar.
   - Criar e pagar um pedido na loja (Simular pagamento). No detalhe: comprar com declaração → "Solicitado" → "Gerado" com rastreio; Imprimir abre a página do falso em outra aba; Cancelar com confirmação → "Cancelado"; comprar de novo com NF-e (chave inválida dá erro no campo).
   - Pedido antigo, feito com o frete falso: a compra pede o serviço e mostra a diferença de preço.
   - Saldo insuficiente (alavanca `saldoPara` no falso, exposta pelo script se for simples; senão coberto pelo spec) → aviso de recarregar a carteira e "Tentar de novo".
   - Como operador: vê o envio, sem botões e com o aviso.
   - Screenshots do detalhe no desktop e no celular.
5. Agente `seguranca-revisor` → correções → commit "Frete (5, fatia 8d-b): etiqueta no painel" → skill `docker-parar-tudo`.

## Fora do escopo
Escolher outro serviço quando a foto do pedido serve, etiquetas em lote, rastreio para o comprador (8e).

## Como executar (sessão nova, depois do `/clear`)
1. Salvar este plano em `docs/planos/etapa-5-fatia-8d-b-painel-etiqueta.md`.
2. Implementar a 8d-b.
