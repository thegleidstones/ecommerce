# 0009: Frete por loja (Melhor Envio)

Data: 21/12/2026. Situação: **Decidido** (etapa 5, fatias 8a e 8b feitas em 21/12/2026). Plano: `docs/planos/etapa-5-frete-melhor-envio.md`, `docs/planos/etapa-5-fatia-8a-base-frete.md` e `docs/planos/etapa-5-fatia-8b-painel-frete.md`. Integração: `docs/integracoes/melhor-envio.md`.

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

## Fatia 8b: frete no painel

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Desconectar | `POST /painel/integracoes/frete/melhor_envio/desconectar`: mantém a linha e zera credencial, vencimento, dica, teste e `ativa`; audita `integracao.desconectada`. Idempotente; 404 sem linha; não depende da fábrica. A tela mostra "Não conectada" (`configurada: false`). Testar sem credencial responde 404. | A tabela não permite DELETE, e os tokens guardados permitiam comprar etiqueta mesmo desativada. |
| Alcance de desconectar | Só o Melhor Envio. | O falso não tem credencial. No Asaas, apagar o token quebraria o webhook de cobranças antigas. |
| Renovação durante desconectar | Descartada (`substituida`): a gravação só acontece se a credencial ainda é a lida. | Já garantido pela 8a. |
| Lojas suspensas | A renovação **continua**. Reavaliar com a rota de suspensão do Master, que ainda não existe. | A suspensão é reversível; parar faria a autorização vencer. |
| Ativar | Nesta ordem: `conexao_nao_testada`, `remetente_incompleto` (fábrica com `exigeRemetente`, conferido pela linha em `frete_loja` na mesma transação), `cotacao_indisponivel`. O falso não exige remetente. | O lojista resolve um passo de cada vez. O PUT dos dados de envio só grava o remetente completo. |
| Tela | Seção Frete em Integrações, com estado por categoria e provedor (o falso existe nas duas); aviso "Sua loja não calcula o frete" sem frete ativo; formulário "Dados de envio". O cartão do Melhor Envio explica que a ativação chega na 8c, no lugar do botão. | Um botão que sempre responde 409 confunde. |
| Página de retorno | `/integracoes/melhor-envio/retorno`, fora do grupo `(painel)`: lê `code`, `state` e `error` e limpa a URL antes de carregar a sessão; `referrer: no-referrer`; chama o concluir uma vez só (o StrictMode roda os efeitos duas vezes). O valor de `error` nunca é exibido. | Dentro do grupo, os valores ficariam na URL até a sessão responder. |

- **Resposta perdida na renovação:** se o Melhor Envio troca o `refresh_token` a cada uso e a resposta se perde, o lojista precisa conectar de novo. A margem de 10 dias não evita isso; o que reduz o risco é o tempo próprio da renovação (20 s) e a gravação repetida até 3 vezes. A conferir no sandbox.
- **Lojas locais fora da semente** ficam sem checkout até conectarem e ativarem um frete pelo painel (falso ou, desde a 8c, Melhor Envio).
- **Desconectar não revoga no Melhor Envio:** apaga os tokens aqui. A tela não promete mais que isso. A conferir no sandbox se há como revogar do lado deles.
- **Credencial ilegível ou ambiente sem aplicativo no worker:** só aviso no log, sem marcar a loja (a causa mais provável é a configuração do servidor). O dono só vê `reautorizar` 15 dias depois do vencimento.

## Fatia 8c: cotação e escolha do frete
Detalhes em `docs/integracoes/melhor-envio.md` (seção Cotação) e no plano `docs/planos/etapa-5-fatia-8c-cotacao-frete.md`.

| Decisão | Escolha | Por quê |
|---|---|---|
| Ativar o Melhor Envio | Liberado (`cotacaoDisponivel = true`). O motivo `cotacao_indisponivel` fica no contrato, sem uso. | A cotação existe. |
| Valor declarado (seguro) | O preço efetivo do item, relido do banco, por unidade. | Decidido com o usuário em 21/12/2026. |
| Dias para postar | Campo novo `postagem_dias` (0 a 30, padrão 0) nos dados de envio, somado ao prazo de toda opção (Melhor Envio, contingência e falso). | O prazo da transportadora começa na postagem, não na compra. Decidido com o usuário. |
| Serviços oferecidos | Todos os que o Melhor Envio devolve sem `error`, por preço (empate: menor prazo). Filtrar fica para depois. | Decidido com o usuário. |
| Cache e disjuntor | Cotação igual vale 10 min; depois de falha que pode passar, 30 s sem chamar o provedor. Ambos por loja no Redis. | O checkout repete a cotação da página sem nova chamada, e um provedor fora do ar não segura cada página por segundos. |
| Escolha no checkout | `opcaoFreteId` opcional; sem ele, a mais barata. O valor é sempre o da cotação da API. 409 `frete_alterado` (id fora da lista) e `sem_entrega` (lista vazia); 503 `frete_indisponivel` com o provedor fora e sem contingência. | O cliente nunca define preço. |
| Foto do frete | `pedidos.frete` (jsonb): provedor, serviço, nome, transportadora, prazo, contingência e volumes. Tipo interno da API, fora do contrato. | A etiqueta (8d) precisa dos volumes cotados. |
| Loja | A escolha fica no cookie `__Host-checkout-frete` (só o id); trocar o CEP apaga a escolha. Lista em `radio` com formulário próprio, sem JS. | Como o CEP: nada na URL. |

## Fatia 8d-a: etiqueta na API
Detalhes em `docs/integracoes/melhor-envio.md` (seção Etiqueta) e no plano `docs/planos/etapa-5-fatia-8d-etiqueta.md`. A tela veio na 8d-b (21/12/2026; plano `docs/planos/etapa-5-fatia-8d-b-painel-etiqueta.md`): seção "Envio" no detalhe do pedido; a escolha do serviço aparece só quando a API pede (409 `servico_obrigatorio`) e mostra a diferença para o frete pago pelo comprador; a aba de impressão abre no clique, sem `opener`, e a URL não é guardada.

| Decisão | Escolha | Por quê |
|---|---|---|
| Permissão | `envios.gerir` para dono e gerente; o operador só vê o envio no detalhe (`pedidos.ler`). | Gasta o saldo da carteira, mas é rotina da expedição. Decidido com o usuário em 21/12/2026. |
| Etiquetas | Uma por volume (tabela `envio_etiquetas`), um envio vigente por pedido (índice único parcial fora os cancelados), sem DELETE. | Correios, J&T e Loggi não aceitam vários volumes num item. Dois cliques não compram duas vezes. |
| Documento | Chave da NF-e (44 dígitos, dígito verificador conferido) ou declaração de conteúdo; o código não decide qual vale. | Regra fiscal fica com o contador (abaixo). |
| Compra e cancelamento | No worker, por eventos do outbox com a marca do pedido; consulta o estado real antes de cada passo; trava por envio no Redis. Varredura a cada 5 min com `envios_a_reconsultar` (só loja e id). | Toda chamada a terceiro roda em fila, é idempotente e confirma o estado no provedor. |
| Falha | Consulta a etiqueta em curso antes de marcar `falhou` com o código; as pagas continuam pagas e a nova tentativa reaproveita toda etiqueta já no provedor (carrinho ou paga). Só sem nenhuma o envio é trocado por um novo. Volume cancelado fora da plataforma: a nova tentativa é recusada e o lojista cancela o envio. | Nunca comprar duas vezes; deixar o lojista trocar documento e serviço quando nada pode ter sido pago. |
| Concorrência na compra | Trava renovada antes de cada passo pago, com a conferência do envio na mesma marca; id do carrinho gravado só se vazio. | A trava fixa de 2 min podia vencer com muitos volumes e o provedor lento, e dois processos pagariam a mesma etiqueta. |
| Pagamento com pendência | Estornado ou com contestação aberta: 409 `pendencia_pagamento` (divergentes não contam). | O dinheiro pode voltar ao comprador. |
| Cancelamento a partir de `falhou` | Permitido quando há etiqueta no provedor (carrinho ou paga). | Senão o saldo de uma compra parcial ficaria preso. |
| Serviço diferente da foto | Com `servicoId` diferente do escolhido no checkout, a API cota de novo e usa o pedido. | O lojista pode mudar de ideia; o preço é o da cotação nova. |
| Impressão | URL pedida na hora, do host do ambiente, nunca guardada; teto por loja. | A URL abre a etiqueta com dados pessoais. |

## Fatia 8e-a: rastreio na API
Detalhes em `docs/integracoes/melhor-envio.md` (seção Rastreio) e no plano `docs/planos/etapa-5-fatia-8e-rastreio.md`. As telas vieram na 8e-b (abaixo).

| Decisão | Escolha | Por quê |
|---|---|---|
| Divisão | 8e-a (API e worker) e 8e-b (painel e loja). | Decidido com o usuário em 21/12/2026. |
| Loja do webhook | Sai da `tag` da etiqueta, depois da assinatura, e só escolhe o contexto: a etiqueta precisa existir nessa loja, sob RLS. | Há um webhook por aplicativo, sem loja no caminho. |
| Teto por IP | Só para assinatura inválida, depois da conferência. | Todos os avisos vêm dos mesmos IPs: um teto geral barraria uma rajada legítima. |
| Estado | Vale a consulta ao provedor, nunca o aviso, e só avança. | Aviso repetido, atrasado ou fora de ordem não muda o resultado. |
| Concorrência | O rastreio não usa a trava do Redis: grava com o envio travado no banco e ignora compra e cancelamento em andamento. | Nada é comprado no rastreio. |
| Falta comprar um volume | O envio fica `falhou` mesmo com outro volume já postado. | O lojista ainda precisa agir; `postado` esconderia o volume que falta. |
| Volume cancelado por fora com outro postado | O envio segue (`postado`, `entregue`), com `etiqueta_cancelada` em `erroCodigo` até o fim. | O pedido não foi completo e o lojista precisa saber. |
| Impressão | Aceita também envio `postado` e `nao_entregue`, só com as etiquetas ainda não postadas. | Com dois volumes, postar um não pode impedir a impressão do outro. |
| Filtro "A enviar" | Pedido pago, sem pagamento estornado ou contestado, e sem envio postado. Pedido enviado sem etiqueta da plataforma continua nele. | "Marcar como enviado" à mão fica para uma fatia própria. Decidido com o usuário. |

**Limitação confirmada com o usuário em 21/12/2026:** com um volume postado, o envio sai de "A enviar" e os volumes restantes não se cancelam pelo painel (só na conta do Melhor Envio). O detalhe do pedido avisa quantos volumes falta postar.

### Eventos da entrega (etapa 6, fatia 2a)
O envio que fica `postado` ou `entregue` grava `envio.postado` ou `envio.entregue` (só `envioId` e `pedidoId`) e a data em que soubemos (`postado_em`, `entregue_em`), na mesma transação do estado e uma vez por envio. `registrarEntrega` (hoje `registrarFatoEnvio`) é chamada nos três pontos que podem levar a esses estados: rastreio, fim da compra e cancelamento recusado. Os e-mails ao comprador os consomem (decisão 0010). Código novo que mude o envio para esses estados também precisa chamá-la.

**Etapa 6, fatia 4b:** a função passou a se chamar `registrarFatoEnvio` e grava também `envio.falhou` (um por pedido de compra, com `solicitado_em` na chave, mais um se o rastreio vir uma etiqueta cancelada por fora) e `envio.nao_entregue` (um por envio). A falha da compra também a chama. A renovação recusada grava `integracao.reautorizar` (só `integracaoId`). Os três geram só o aviso por e-mail ao lojista.

## Fatia 8e-b: rastreio no painel e na loja
Plano: `docs/planos/etapa-5-fatia-8e-b-telas-rastreio.md`. Contrato, banco, API e worker não mudam. Publicar a API da 8e-a antes da loja e do painel.

| Decisão | Escolha | Por quê |
|---|---|---|
| Cancelar um envio `falhou` | O botão aparece com etiqueta no provedor e nenhuma postada. | Com uma postada, a API aceita o pedido, mas o worker sempre recusa e pode cancelar outro volume antes disso. |
| Tentar de novo com etiqueta cancelada por fora | Só quando nenhuma outra etiqueta está no provedor. | A API responde 409; o caminho é cancelar e comprar de novo. |
| Texto de `etiqueta_cancelada` | Depende das outras etiquetas: resolver na conta do Melhor Envio, cancelar e comprar de novo, ou tentar de novo. | Um texto único mandaria o lojista a uma ação que a API recusa. |
| Selo na lista | Textos próprios ("Etiqueta pronta", "Etiqueta com falha"); envio cancelado não tem selo. | Ao lado do status do pedido, "Cancelado" ou "Falhou" pareceria do pedido. |
| Entrega na loja | Situação, transportadora e links em nova aba com `noopener noreferrer`, sem JavaScript, sem atualização automática e sem dado pessoal. | O endereço da página tem o id do pedido e não pode ir ao site de rastreio. |

## Cancelar o pedido e o envio (etapa 5, fatia 9a)
Com etiqueta em andamento, comprada ou gerada, o pedido pago não é cancelado: cancele a etiqueta antes. Envio `postado`, `entregue` ou `nao_entregue` também impede. Envio `falhou` sem etiqueta no provedor passa a `cancelado` junto com o pedido. Ver a decisão 0008.

## Revisão de segurança da 8e-b (21/12/2026)
Nada crítico, alto nem médio. Corrigido o único baixo, que vinha da 8d-b: o cancelamento recusado devolve o envio a `gerado` com o código do erro, e a tela dizia "Etiqueta pronta para imprimir" em vez da recusa.

## Revisão de segurança da 8e-a (21/12/2026)
Nada crítico nem alto. Corrigidos o médio (com um volume postado, os outros não se imprimiam) e os três baixos (etiqueta postada e cancelada na mesma resposta podia liberar nova compra; volume cancelado sumia quando outro era postado; envio que o provedor não responde segurava a vez dos outros na varredura).

## Revisão de segurança da 8c (21/12/2026)
Nada crítico nem alto. Corrigidos os dois médios (recusa definitiva do provedor caía na contingência e podia ser provocada pelo comprador; sem teto por loja, quem variasse CEP e carrinho esgotava a cota do Melhor Envio da loja e abria o disjuntor para todos) e os baixos (remoção do cookie `__Host-` sem `Secure`; ids estranhos e listas sem teto nos volumes; limites de texto e valor na opção de frete, com aviso de frete zerado; teste do disjuntor entre lojas; aviso de variação sem medida uma vez a cada 15 min). A verificação achou também que o serviço de cotação subia no worker sem os tetos: ele passou a existir só na API (módulo da vitrine).

## Pendências
- ~~**Desconectar (fatia 8b)**~~: feito na 8b (ver acima). A varredura continua renovando lojas suspensas; reavaliar com a suspensão do Master.

## Revisão de segurança (21/12/2026)
Nada crítico nem alto. Corrigidos o médio (tempo e gravação da renovação) e três baixos (testar apagava o aviso `reautorizar`; integração sem solução ficava para sempre na varredura; colunas do remetente fora do `redact`). O quarto baixo é a pendência "Desconectar".

## Revisão de segurança da 8b (21/12/2026)
Nada crítico, alto nem médio. Dos seis baixos, corrigido o texto de desconectar (agora diz que nada muda na conta do Melhor Envio). Os demais ficam aceitos ou como pendência:
- **URL de autorização:** o painel segue a URL que a API monta a partir da configuração, aceitando `http` (o servidor falso local usa). Pendência: exigir `https` e o domínio do Melhor Envio fora do desenvolvimento.
- **Autorização em andamento ao desconectar:** um `state` emitido antes de desconectar ainda conclui nos 10 minutos seguintes. Aceito: é o mesmo dono, na mesma loja, e a conexão volta não testada e inativa.
- **`code` e `state` nos logs de acesso de quem hospedar o painel:** pendência para quando a hospedagem for decidida: não registrar a query de `/integracoes/melhor-envio/retorno` e mandar `Referrer-Policy: no-referrer` também por cabeçalho.
- **Testar desconectada gasta o teto de testes antes do 404:** aceito; não chama terceiro.

## Dúvidas para o contador e o jurídico
O código não decide nenhuma destas:
- **Inscrição estadual do remetente:** é opcional aqui. Confirmar com o contador quando ela é obrigatória para emitir a etiqueta (contribuinte de ICMS, transportadora privada) e se basta a declaração de conteúdo para quem não emite NF-e.
- **Frete no valor da nota:** como o frete cobrado do comprador, inclusive o de contingência, entra na NF-e e nos impostos.
- **Contingência diferente do custo real:** se o lojista pode cobrar mais ou menos que o frete contratado, e como informar isso ao comprador.
- **LGPD:** nome, documento e endereço do comprador irão ao Melhor Envio e às transportadoras na fatia 8d. Incluir no aviso de privacidade; base legal e papel de cada parte a definir com o jurídico.
