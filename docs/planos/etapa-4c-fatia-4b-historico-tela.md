# Próxima: fatia 4b (histórico na tela Aparência), esboço
Copiar para `docs/planos/etapa-4c-fatia-4b-historico-tela.md` e detalhar depois da 4a.
- Seção "Histórico" em `/aparencia`: lista paginada de `GET /painel/tema/versoes` (versão, data, selo "atual", aviso de `imagensIndisponiveis`, `valida: false` desabilitada).
- "Ver": `GET /painel/tema/versoes/:versao` na `previa-tema.tsx` (modo "Versão N").
- "Restaurar" (`aparencia.editar`): confirma (o rascunho em edição é descartado), `POST .../restaurar` com a `revisao`; mostra `imagensRemovidas`; 409 com "Recarregar"; o formulário recebe o novo rascunho.
- Testes de unidade das funções novas; verificação no navegador; decisão 0007 (fatia 4b) e fechamento da 4c.
