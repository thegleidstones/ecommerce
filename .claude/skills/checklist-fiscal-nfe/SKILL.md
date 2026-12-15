---
name: checklist-fiscal-nfe
description: Checklist para implementar ou alterar emissão de NF-e (cadastro fiscal, empresa emitente, certificado, fluxo, rejeições, cancelamento e guarda de XML). Use em qualquer mudança do módulo fiscal.
---
# Checklist fiscal (NF-e)

Leia docs/ARQUITETURA.md (seção 8.4). Regras tributárias NÃO são decididas pelo código: o contador do lojista valida. Consulte a documentação do provedor fiscal e a legislação vigente (inclusive os campos de IBS e CBS da reforma tributária, conferindo os prazos atuais).

## Escopo
- NF-e para vendas online com entrega. NFC-e está em stand-by, mas mantenha o modelo preparado (CSC, série própria, documento separado).

## Empresa emitente (por loja)
- CNPJ, inscrição estadual, regime tributário, endereço, ambiente (homologação ou produção), série e numeração inicial.
- Certificado A1 (.pfx) com senha, criptografados (envelope com KMS). Valide ao enviar e avise 30, 15 e 7 dias antes de vencer.
- Numeração controlada pelo provedor ou por sequência com trava. Sem buracos: use inutilização quando necessário.

## Cadastro fiscal do produto
- NCM, origem, CFOP, CST ou CSOSN, CEST (quando aplicável), GTIN, unidade.
- Variações (tamanho e cor) herdam do produto principal.
- Regras por regime (Simples Nacional, Lucro Presumido) e por operação (venda, devolução, troca, bonificação). A substituição tributária varia por estado.
- Validação prévia avisa campos faltando antes de tentar emitir.

## Fluxo
1. Pedido pago e confirmado (evento do outbox).
2. Worker monta a nota e envia ao provedor, com o número do pedido como referência (idempotência).
3. Webhook de autorização: confirmar na API, guardar XML e DANFE (R2) e uma cópia própria dos XMLs.
4. Enviar a nota ao comprador e disponibilizar os dados para a etiqueta de frete.

## Tratamento de erros e operações
- Rejeições da SEFAZ mostradas em linguagem simples, com a ação sugerida. Repetição só quando seguro.
- Cancelamento, carta de correção, inutilização, devolução e contingência, respeitando prazos.
- Conciliação: pedido pago sem nota autorizada, notas rejeitadas, buracos de numeração.
- Perfil de acesso do contador e exportação mensal dos XMLs.

## Testes
- Homologação do provedor, casos de rejeição simulados, certificado vencido, mesma nota repetida (idempotência) e isolamento entre lojas.
