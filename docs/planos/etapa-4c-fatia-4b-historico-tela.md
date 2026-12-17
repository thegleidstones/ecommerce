# Etapa 4c, fatia 4b: histórico do tema na tela Aparência

## Contexto
A 4c (decisão 0007) tem as fatias 1, 2, 3 e 4a feitas. A API do histórico existe desde a fatia 3 (`GET /painel/tema/versoes`, `GET /painel/tema/versoes/:versao`, `POST .../:versao/restaurar`), mas o lojista não tem como usá-la: a tela `/aparencia` (4a) só edita e publica. Esta fatia põe o histórico na mesma tela (listar, ver uma versão na prévia, restaurar para o rascunho) e **fecha a 4c**.

Só painel e docs: sem migração, sem rota nova, sem mudança no contrato. Copiar este plano para `docs/planos/etapa-4c-fatia-4b-historico-tela.md` (substitui o esboço).

## Contrato (só reaproveitar, `packages/contratos/src/tema/tema.ts`)
`listaVersoesTemaRespostaSchema`, `versaoTemaRespostaSchema`, `restaurarVersaoTemaRespostaSchema` (`imagensRemovidas: { logo, banners }`), `VersaoTemaResumo`, `paginacaoConsultaSchema`.

## Painel (`apps/painel/src/`)

**`lib/aparencia.ts`** (chamadas e regras puras, mesmo estilo das existentes):
- `listarVersoesTema(api, pagina)` → `GET /painel/tema/versoes?pagina=&porPagina=10`.
- `buscarVersaoTema(api, versao)` → `GET /painel/tema/versoes/:versao`.
- `restaurarVersaoTema(api, versao, revisao)` → `POST .../restaurar` com `{ revisao }`.
- `textoImagensRemovidas({ logo, banners })` → `null` ou "O logo e 2 banners saíram porque as imagens foram excluídas."
- `textoConfirmarRestaurar(versao, alterado, alteracoesPendentes)` → texto do `window.confirm` (avisa que o que está em edição/rascunho não publicado é descartado e que a loja só muda ao publicar).

**`app/(painel)/aparencia/secao-historico.tsx`** (novo): seção "Histórico" abaixo dos banners, fora do `fieldset` desabilitado (o somente leitura também lista e vê).
- Lista paginada (`componentes/paginacao.tsx`): "Versão N", data (`formatos.ts`), selo "Atual", aviso "N imagem(ns) excluída(s): sairão ao restaurar", `valida: false` → "Formato antigo, não pode ser aberta" com botões desabilitados.
- "Ver": busca a versão e entrega ao pai (`aoVer(versaoResposta)`); no celular troca para a aba "Ver prévia".
- "Restaurar" só com `aparencia.editar`: `window.confirm`, depois `aoRestaurar(versao)`.
- Recarrega a lista depois de publicar (nova versão) — o pai passa uma chave (`dados.versao`) como dependência.
- Vazio: "Nenhuma publicação ainda."

**`previa-tema.tsx`**: terceiro modo `{ versao: VersaoTemaResposta }` ("Versão N", com botão "Fechar" que volta a "Em edição"). O modo passa a ser controlado pelo pai (prop `modo` + `aoMudarModo`) para o "Ver" do histórico poder abri-lo. Imagem excluída cai no espaço vazio que `ImagemTema` já mostra; nota "Imagens excluídas não aparecem" quando `imagensIndisponiveis > 0`.

**`aparencia.tsx`**:
- Estado `modoPrevia` (sobe de `PreviaTema`).
- `restaurar(versao)`: `setOcupado('restaurar')`, chama a API com `dados.revisao`, `aplicarTema(resposta)` (o formulário recebe o novo rascunho), prévia volta a "Em edição", resultado de sucesso "Versão N copiada para o rascunho. Publique para a loja mudar." + `textoImagensRemovidas`. 409 → `tratarFalha` (já mostra "Recarregar"); 404/422 → mensagem da API e lista relida.
- Restaurar com o formulário alterado: o confirm diz que as mudanças não salvas se perdem (o `beforeunload` não é afetado).

**`globais.css`**: poucas classes para a lista (reaproveitar `lista-cartoes`/`etiqueta` onde der).

## Testes
- Unidade em `apps/painel/src/lib/aparencia.spec.ts`: as 3 chamadas com `api` falso (caminho, método, corpo, `porPagina`), `textoImagensRemovidas` (nada, só logo, só banners, plural), `textoConfirmarRestaurar` (com e sem alterações).
- Sem e2e novo (rotas inalteradas; a fatia 3 já cobre API e isolamento).
- `pnpm --filter @ecommerce/painel lint typecheck test build`.

## Verificação no navegador (Aurora)
Subir só Postgres, Redis e MinIO (skill `docker-subir-etapa`), API, worker e painel. Publicar 2–3 versões diferentes; conferir lista e selo "Atual"; "Ver" uma antiga na prévia (desktop e 375 px); excluir uma imagem usada só numa versão antiga e ver o aviso; restaurar (rascunho muda, vitrine não, aviso de imagens removidas); publicar e ver a vitrine mudar; 409 com duas abas; operador vê a lista sem "Restaurar".

## Fechamento
- `docs/decisoes/0007-painel-4c.md`: tabela da fatia 4b, tirar "Fatia 4b" das pendências, situação **Decidido** (4c fechada).
- `docs/planos/etapa-4-loja-checkout.md`: 4b da fatia 4 e 4c **Feitas**; apontar a próxima etapa.
- `seguranca-revisor` antes do commit; commit "Aparência (4c, fatia 4b): histórico na tela"; depois `docker-parar-tudo`.
