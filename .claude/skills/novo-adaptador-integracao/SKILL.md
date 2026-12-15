---
name: novo-adaptador-integracao
description: Cria um adaptador de integração externa (pagamento, frete, fiscal, marketplace, anúncios, WhatsApp) com interface comum, idempotência, webhook validado e testes. Use ao adicionar ou alterar um provedor.
---
# Novo adaptador de integração

Leia docs/ARQUITETURA.md (seção 8: introdução e a subseção da categoria). Consulte a documentação OFICIAL do provedor para endpoints, campos e limites. Não presuma nada de memória.

## Passos
1. Identifique a categoria e use a interface comum dela (veja `exemplo-interface.ts`). Se não existir, crie a interface antes do adaptador.
2. Credenciais por loja, criptografadas (envelope com KMS), nunca em log. Inclua `testarConexao` para o botão "Testar" do painel do lojista.
3. Toda operação que cria ou altera algo externo recebe uma chave de idempotência (por exemplo, o número do pedido) e roda em fila, com timeout, retry com espera crescente e disjuntor.
4. Normalize erros em um formato único (código, mensagem em português, se vale repetir).
5. Webhooks: validar assinatura quando o provedor oferece, responder rápido, enfileirar e CONFIRMAR o estado real na API do provedor (valor, loja e transação) antes de mudar o pedido. Processar o mesmo webhook duas vezes não pode ter efeito duplicado.
6. Nunca guardar dados de cartão. Guardar só tokens e identificadores externos.
7. Respeite limites de requisições do provedor e renove tokens automaticamente quando houver OAuth.
8. Registre a rotina de conciliação do provedor (divergências entre o provedor e os pedidos).
9. Testes: unitários do adaptador, servidor falso do provedor para os casos de erro, timeout e webhook repetido, e teste de integração no sandbox quando existir.
10. Documente em `docs/integracoes/<provedor>.md`: como conectar, limites, custos, pendências.
