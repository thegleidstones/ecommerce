# Etapa 5, fatia 8e-b: rastreio no painel e na loja

## Contexto
A 8e-a (commit d998ab8) entregou o rastreio na API: webhook, reconsulta, estados `postado`, `entregue` e `nao_entregue`, `urlRastreio` por etiqueta, `envio` no pedido do comprador, `envioEstado` e filtro `aEnviar` na lista. Nada disso aparece nas telas. A 8e-b mostra ao lojista e ao comprador e fecha o frete. Base: `docs/planos/etapa-5-fatia-8e-rastreio.md` (seção 8e-b).

**Escopo:** só telas, demonstração local e documentação. **Contrato, banco, API e worker não mudam.**

**Decidido com o usuário (21/12/2026):** com um volume postado, o pedido sai de "A enviar" e os volumes restantes não se cancelam pelo painel. Fica como está, e o detalhe avisa quantos faltam postar.

## Painel

### Regras puras: `apps/painel/src/lib/envios.ts`
- **`acoesEnvio`** passa a receber `Pick<EnvioPainel, 'estado' | 'etiquetas'>` e a seguir o que a API já aceita (`EnviosService.cancelar`, `urlImpressao`, `conferirRepeticao`):

| Botão | Quando (além da permissão) |
|---|---|
| Imprimir | envio `gerado`, `postado` ou `nao_entregue`, com alguma etiqueta `gerada` |
| Cancelar | `comprado`, `gerado`, ou `falhou` com etiqueta no provedor (`no_carrinho` em diante) e **nenhuma postada** |
| Tentar de novo | `falhou`, exceto com etiqueta cancelada junto de outra ainda no provedor (a API responde 409) |
| Comprar | como hoje |

  A API aceita cancelar um `falhou` com volume postado, mas o worker sempre recusa, e pode cancelar outro volume antes disso. Por isso o botão não aparece.
- **`mensagemErroDoEnvio(envio)`**: usa `mensagemErroEnvio`, menos em `etiqueta_cancelada`, cujo texto depende do caso:
  - algum volume postado: resolver o que falta na conta do Melhor Envio;
  - outra etiqueta no provedor: "Cancele as etiquetas e compre de novo.";
  - nenhuma no provedor (volume único): "Tente de novo." O cancelamento seria recusado aqui, então o texto único do plano geral não serve.
- **`volumesAPostar(envio)`**: etiquetas `comprada` ou `gerada` num envio `postado` ou `nao_entregue`.
- **`SELO_ENVIO: Record<EstadoEnvio, string | null>`** para a lista. Os rótulos do detalhe ficam ambíguos ao lado do status do pedido ("Pago" e "Cancelado"): "Etiqueta solicitada", "Etiqueta comprada", "Etiqueta pronta", "Cancelando etiqueta", "Etiqueta com falha", "Postado", "Entregue", "Não entregue"; `cancelado` não tem selo. Cores de `CLASSE_ESTADO_ENVIO`.

### Detalhe: `pedidos/detalhe/envio.tsx` e `detalhe-pedido.tsx`
- Código de rastreio como link (`etiqueta.urlRastreio`, `target="_blank"`, `rel="noopener noreferrer"`, nome acessível com "abre em outra aba"); sem URL, só o texto. A situação por volume já existe.
- Etiqueta postada sem código: "O código pode levar até 1 dia útil."
- Aviso "Falta postar N volume(s)" com `volumesAPostar`.
- `aguardarEnvio`: usar `mensagemErroDoEnvio`; compra que termina em `postado`, `entregue` ou `nao_entregue` sem erro diz que a etiqueta já foi postada (hoje diria "em andamento").

### Lista: `pedidos/lista-pedidos.tsx`
- Caixa "Só a enviar" ligada a `aEnviar=true` na query string, no padrão de `aDevolver`: `Filtros`, `lerConsulta`, `chave` do efeito, `filtrando` e "Limpar filtros".
- Texto vazio "Nenhum pedido a enviar." Os ternários aninhados viram uma função pequena, com o texto específico só quando há um único filtro.
- Selo do envio em `SeloStatus` (cartão e tabela).

## Loja
- **`apps/loja/src/lib/pedido.ts`**: `entregaDoPedido(pedido)` devolve null sem `envio`; senão título ("Postado", "Entregue" ou "Não entregue: fale com a loja"), transportadora, rastreios e `aguardandoCodigo` (postado e sem código).
- **`(checkout)/pedido/[id]/page.tsx`**: bloco "Entrega" (`<section>` com `h2`) entre o pagamento e os itens. Links em nova aba com `noopener noreferrer` (a URL da página tem o id do pedido). Com vários volumes, uma lista de links. Sem código: "O código de rastreio aparece aqui em até 1 dia útil."
- `globais.css`: `.pedido__entrega`, com código longo quebrando linha a 375 px.
- Sem JavaScript, atualização automática, nome, endereço ou `style={...}` (CSP). `segundosAteAtualizar` não muda.

## Demonstração: `apps/api/test/apoio/demonstracao-melhor-envio.ts`
O servidor falso (`melhor-envio-falso.ts`) não muda: já tem `etiquetas`, `volumesPac` e `webhook(id, evento)`.

| Comando | Efeito |
|---|---|
| `etiquetas` | lista id e situação |
| `postar [id]`, `entregar [id]`, `nao-entregar [id]` | muda a situação e envia o webhook assinado; sem id, todas as que podem avançar |
| `cancelar-por-fora [id]` | cancela no provedor e avisa (evento `cancelled`, status `canceled`) |
| `volumes N` | o PAC passa a ter N volumes na cotação |

- Envia para `${DEMO_API_URL}/webhooks/frete/melhor_envio` (padrão `http://localhost:3000`, só na demonstração) e escreve o status da resposta. API fora do ar vira mensagem, sem derrubar o processo.
- Os dois últimos comandos são novos em relação ao plano geral: sem eles não dá para conferir no navegador o cancelamento por fora nem o envio parcial.

## Testes
- `apps/painel/src/lib/envios.spec.ts`: `acoesEnvio` em todos os estados e nas combinações de etiquetas (falhou só com pendentes, no carrinho, uma postada, cancelada com outra paga, cancelada sozinha; postado com e sem `gerada`); textos de `etiqueta_cancelada`; `volumesAPostar`; selo em todo estado.
- `apps/loja/src/lib/pedido.spec.ts`: sem envio, as três situações, sem código, vários códigos.
- Sem e2e novo: a API não muda e o e2e da 8e-a já cobre filtro e resposta.

## Verificação
1. Skill `docker-subir-etapa` (Postgres, Redis e MinIO se a loja precisar das imagens); `db:migrate` (0028) e `db:seed`.
2. `pnpm --filter @ecommerce/painel test`, `pnpm --filter @ecommerce/loja test`, depois `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
3. Navegador, também a 375 px, com API, worker, painel, loja e a demonstração. O `.env` precisa das variáveis que a demonstração escreve. Ela lê comandos do terminal: subir com a entrada ligada a um arquivo (`tail -f comandos.txt | pnpm --filter @ecommerce/api demo:melhor-envio`), não pelo `launch.json`. Reiniciar o falso apaga etiquetas e tokens.
   - Loja Aurora: conectar e ativar o frete, comprar na loja, simular o pagamento e comprar a etiqueta. O pedido aparece em "Só a enviar" e a loja ainda não mostra "Entrega".
   - `postar`: o painel mostra "Postado" e o link; a loja mostra "Entrega"; o pedido sai do filtro. `entregar`: "Entregue" nos dois. Outro pedido com `nao-entregar`.
   - `volumes 2`, postar só um: aviso de volume faltando, imprimir disponível, cancelar não.
   - `volumes 2`, `cancelar-por-fora` em um: "Cancelar etiquetas" aparece, "Tentar de novo" não; cancelar e comprar de novo funciona.
   - Como operador: vê o rastreio, sem botões. Console sem erro de CSP na loja.
4. Agente `seguranca-revisor` → correções → commit "Frete (5, fatia 8e-b): rastreio no painel e na loja" → skill `docker-parar-tudo`.

## Documentação
- `docs/planos/etapa-5-fatia-8e-b-telas-rastreio.md` (este plano) e o ponteiro em `etapa-5-fatia-8e-rastreio.md`.
- `docs/decisoes/0009-frete.md`: seção da 8e-b e revisão de segurança; a limitação do envio parcial passa de "a confirmar" para confirmada em 21/12/2026.
- `docs/integracoes/melhor-envio.md`: telas e comandos novos da demonstração.
- `etapa-5-frete-melhor-envio.md` e `etapa-5-pagamentos-frete-fiscal.md`: 8e e frete concluídos no código; o que falta é conferir no sandbox.

**Ordem de publicação:** API da 8e-a antes da loja e do painel.

## Fora do escopo
"Marcar como enviado" à mão, cancelamento parcial pelo painel, e-mail ao comprador, etiquetas em lote, contagem de "a enviar" em faixa e cadastro do webhook na Área Dev (depende do usuário).

## Como executar (sessão nova, depois do `/clear`)
```
Implemente a etapa 5, fatia 8e-b, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-fatia-8e-b-keen-umbrella-of-9adbe6b7-c224-49a8-a8ce-50ab536e1344.md
```
Primeiro passo da implementação: salvar este plano em `docs/planos/etapa-5-fatia-8e-b-telas-rastreio.md`.
