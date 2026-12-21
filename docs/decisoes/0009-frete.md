# 0009: Frete por loja (Melhor Envio)

Data: 21/12/2026. Situação: **Decidido** (etapa 5, fatia 8a feita em 21/12/2026). Plano: `docs/planos/etapa-5-frete-melhor-envio.md` e `docs/planos/etapa-5-fatia-8a-base-frete.md`. Integração: `docs/integracoes/melhor-envio.md`.

O frete passa a ser uma integração por loja, na mesma tabela e com as mesmas regras da decisão 0008. O provedor global da etapa 4 (`PROVEDOR_FRETE`) deixa de existir.

**Decidido com o usuário em 21/12/2026:** o lojista conecta a própria conta do Melhor Envio por OAuth; o comprador escolhe a transportadora, com a mais barata já marcada; com o provedor fora do ar, vale um valor fixo de contingência definido pelo lojista; o escopo é cotação, etiqueta e rastreio.

## Fatia 8a: base na API

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Tabela | `integracoes_loja` ganha a categoria `frete`, com CHECK do provedor por categoria (`falso` e `melhor_envio`), e `credencial_expira_em` (migração `0025_frete_base`). | O modelo da 0008 já previa outras categorias. |
| Contrato | A resposta da integração é uma união por `categoria`: `metodos` e `metodosSuportados` só existem em `pagamento`. A lista ganha `provedoresFrete`. | Frete não tem forma de pagamento. |
| Provedor por loja | `ResolvedorProvedorFrete.daLoja(tenantId)` devolve o adaptador da integração ativa, montado por `FabricasFrete`. Sem integração, com provedor indisponível no ambiente ou credencial ilegível: null, sem cair no falso. | Mesma regra do pagamento: nunca cobrar por um provedor que o lojista não escolheu. |
| Checkout | Sem frete ativo, a cotação e o checkout respondem 409 `frete_indisponivel`. No checkout, a conferência fica depois da de pagamento e antes dos tetos. | Recusar cedo, sem gastar o limite do comprador. |
| Falso | Conecta sem credencial, só onde os falsos valem. A semente o ativa na Aurora e na Brisa. `FRETE_FIXO_CENTAVOS` continua. | Igual ao pagamento falso. |
| Ativar o Melhor Envio | Recusado com 409 `cotacao_indisponivel` até a fatia 8c (`cotacaoDisponivel` na fábrica). | Sem cotação, ativá-lo pararia o checkout da loja. |
| Autorização (OAuth) | `state` aleatório de 32 bytes, de uso único, válido por 10 min, preso à loja e ao usuário que pediu. O Redis guarda só o SHA-256 dele. Teto de 10 por loja em cada etapa. | Impede que alguém conecte a própria conta na loja de outro. |
| Página de retorno | No painel, não na API. | O cookie da sessão é `SameSite=Strict` e não vem num redirecionamento de outro site. |
| Troca do código | Síncrona, dentro da requisição e fora de transação. **Exceção à regra "chamada a terceiro só em fila"**, como no Turnstile. | O código vence logo e o lojista espera na página. Repetir não duplica nada: o código vale uma vez, e a falha pede nova autorização. |
| Autorizar de novo | Desativa a integração e pede novo teste. | Igual à troca de chave do Asaas (0008): a conta pode ser outra. |
| Renovação | Tarefa diária no worker, com um job por integração, para tokens a menos de 10 dias do fim. Trava por loja no Redis. Grava só se a credencial cifrada ainda é a lida. Não desativa a integração. | Duas réplicas chamam o provedor uma vez; uma autorização nova no meio não é sobrescrita. |
| Recusa na renovação | Do `refresh_token`, ou vencido há mais de 15 dias (os 45 dele já passaram): `falhou` com `reautorizar`, sem desativar. Nesse estado, testar responde 409 `reautorizar`: o acesso ainda pode valer uns dias, e um teste `ok` esconderia o aviso. Do aplicativo: erro da plataforma, só no log e na fila; nenhuma loja é marcada. | Um segredo errado no servidor não pode marcar todas as lojas. |
| Varredura | Função `integracoes_a_renovar`, do papel `varredor_pedidos`, que enxerga só id, loja, vencimento e código do erro. Devolve ids. | A credencial nunca sai do RLS da loja, nem cifrada. |
| Dados de envio | Tabela `frete_loja`, uma linha por loja: remetente, inscrição estadual e contingência (valor e prazo, os dois ou nenhum). `GET` e `PUT /painel/frete`. | Remetente é exigido na etiqueta (8d) e a origem, na cotação (8c). |
| Permissão | `integracoes.gerir`, só o dono, também para ler os dados de envio. | Têm documento e definem valor cobrado do comprador. |
| Auditoria e log | `integracao.renovada`, `integracao.renovacao_recusada` e `frete.dados_alterados` (só os nomes dos campos). O `redact` cobre tokens, `code`, `state`, segredos do aplicativo e `remetente`. O `code` de um erro (`err.code`) continua visível. | Nenhum segredo nem dado pessoal fora do cofre e da tabela. |

## Riscos aceitos
- **Resposta perdida na renovação:** se o Melhor Envio troca o `refresh_token` a cada uso e a resposta se perde, o lojista precisa conectar de novo. A margem de 10 dias não evita isso; o que reduz o risco é o tempo próprio da renovação (20 s) e a gravação repetida até 3 vezes. A conferir no sandbox.
- **Lojas locais fora da semente** ficam sem checkout até conectarem um frete, o que até a fatia 8b só dá para fazer pela API.
- **Credencial ilegível ou ambiente sem aplicativo no worker:** só aviso no log, sem marcar a loja (a causa mais provável é a configuração do servidor). O dono só vê `reautorizar` 15 dias depois do vencimento.

## Pendências
- **Desconectar (fatia 8b):** hoje `desativar` mantém os tokens guardados e renovados, e eles permitem comprar etiqueta. Criar a ação que apaga credenciais e vencimento, com auditoria, e avaliar se a varredura deve pular lojas suspensas.

## Revisão de segurança (21/12/2026)
Nada crítico nem alto. Corrigidos o médio (tempo e gravação da renovação) e três baixos (testar apagava o aviso `reautorizar`; integração sem solução ficava para sempre na varredura; colunas do remetente fora do `redact`). O quarto baixo é a pendência "Desconectar".

## Dúvidas para o contador e o jurídico
O código não decide nenhuma destas:
- **Inscrição estadual do remetente:** é opcional aqui. Confirmar com o contador quando ela é obrigatória para emitir a etiqueta (contribuinte de ICMS, transportadora privada) e se basta a declaração de conteúdo para quem não emite NF-e.
- **Frete no valor da nota:** como o frete cobrado do comprador, inclusive o de contingência, entra na NF-e e nos impostos.
- **Contingência diferente do custo real:** se o lojista pode cobrar mais ou menos que o frete contratado, e como informar isso ao comprador.
- **LGPD:** nome, documento e endereço do comprador irão ao Melhor Envio e às transportadoras na fatia 8d. Incluir no aviso de privacidade; base legal e papel de cada parte a definir com o jurídico.
