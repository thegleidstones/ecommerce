---
name: novo-campo-ponta-a-ponta
description: Adiciona, altera ou remove um campo, rota ou evento que atravessa camadas (contrato, banco, API, telas, busca, feeds, fiscal). Use sempre que a mudança tocar mais de uma camada.
---
# Novo campo ponta a ponta

Leia docs/ARQUITETURA.md (seções 4 e 5) e, se o campo for de produto, docs/modulos/produtos.md.

## Antes de editar
Liste quais camadas abaixo a mudança atinge e diga por que as demais ficam de fora. Confirme: o campo é do produto, da variação ou de outra entidade? É obrigatório? O que acontece com os registros que já existem?

## Ordem
1. **Contrato** (`packages/contratos`): schema Zod e tipos. Rode a checagem de tipos para ver o que quebrou.
2. **Banco** (`apps/api`, migrações): duas etapas e reversível. Coluna nova entra opcional ou com padrão; obrigatoriedade vem depois de preencher os dados. Tabela nova segue a skill nova-tabela-multitenant.
3. **API:** serviço, persistência e resposta. Não expor campos internos.
4. **Eventos:** se outro processo depende do dado, grave no outbox (skill novo-evento-outbox). Consumidores precisam aceitar eventos antigos, sem o campo.
5. **Telas:** formulários do painel (mesmo schema do contrato), loja e Master, quando exibirem o dado.
6. **Cache:** invalidar por loja o que passa a mostrar o campo.
7. **Busca:** esquema, indexação e reindexação (quando o Typesense existir).
8. **Feeds e marketplaces:** mapeamento do campo por canal.
9. **Fiscal:** se entra na nota, seguir a skill checklist-fiscal-nfe. Regra tributária em dúvida vai para `docs/`.
10. **Importação e exportação:** planilhas e dados de exemplo.

## Compatibilidade
API e telas podem estar em versões diferentes durante o deploy: nunca remova ou renomeie um campo em uso na mesma versão.

## Verificação
- `turbo run lint test build --filter=...[origin/main]` (ou o filtro do app alterado).
- Teste do campo de ponta a ponta (gravar, ler, exibir) e isolamento entre lojas nas rotas afetadas.
- Atualize a documentação do módulo.
