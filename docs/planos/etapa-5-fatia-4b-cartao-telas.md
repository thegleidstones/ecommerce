# Etapa 5, fatia 4b: cartão pela fatura hospedada (loja e painel)

Data: 18/12/2026. Situação: **feita em 18/12/2026**. Depende da 4a (`etapa-5-fatia-4a-cartao-fatura.md`, commit cf32fac), que traz o contrato, o banco e a API. Plano geral: `etapa-5-pagamentos-frete-fiscal.md`. Decisão: `docs/decisoes/0008-integracoes-pagamentos.md`.

## Contexto
Decidido com o usuário em 18/12/2026: cartão pela **fatura hospedada** do Asaas (`invoiceUrl`, escopo PCI SAQ-A), **só à vista**. Depois da 4a, a API aceita cartão quando a integração ativa o habilita (`integracoes_loja.metodos`, `PUT /painel/integracoes/pagamento/:provedor/metodos`), a resposta do pedido traz `urlPagamento`, e a forma não habilitada dá 409 `metodo_indisponivel`. Faltava o comprador escolher cartão (a loja forçava Pix em `METODOS_DISPONIVEIS` e em `estadoInicial`) e o dono habilitar as formas de pagamento no painel. Esta fatia fecha o cartão à vista de ponta a ponta.

**Origem dos métodos na loja**, decidido com o usuário em 18/12/2026: uma **rota própria sem cache** (`GET /vitrine/pagamento`), chamada só pela página de checkout (já `private, no-store`). Sem campo em `/vitrine/loja` e sem invalidação de cache: o que o dono muda no painel vale na próxima visita ao checkout.

## O que entrou

**Contrato** (`packages/contratos/src/vitrine/vitrine.ts`)
- `pagamentoVitrineRespostaSchema = { metodos: MetodoPagamento[] }` (vazio = loja sem integração ativa). Teste no `vitrine.spec.ts`.

**API** (`apps/api/src/modules/vitrine/`)
- `GET /vitrine/pagamento` no `checkout.controller.ts` (mesma guarda de assinatura da vitrine; a loja vem do Host assinado). `CheckoutService.pagamento()` chama `ResolvedorProvedorPagamento.metodosAtivos(tenantId)` (sem decifrar credencial nem chamar o provedor) e devolve `metodos ?? []`. `Cache-Control: no-store`.
- e2e: Aurora devolve Pix e cartão, Brisa só Pix (isolamento), sem assinatura 401 (`checkout.e2e.spec.ts`); loja nova sem integração `[]`, ativada `['pix']`, depois do PUT `['pix','cartao']`, desativada `[]`, tudo na hora (`integracoes.e2e.spec.ts`).

**Loja** (`apps/loja`)
- `lib/api-vitrine.ts`: `lerMetodosPagamento(contexto)` com `lerDaApi` direto (nunca `lerEmCache`), validado pelo schema.
- `(checkout)/checkout/page.tsx`: sai `METODOS_DISPONIVEIS`; as opções vêm da resposta. Lista vazia: o aviso `pagamento_indisponivel` no lugar do formulário.
- `lib/checkout.ts`: `estadoInicial(chave, total, metodos)` marca a primeira forma aceita (sai o `'pix'` fixo); a mensagem de `metodo_indisponivel` vira "Esta forma de pagamento não está disponível. Escolha outra."
- `lib/pedido.ts`: `estadoPix` → `estadoPagamento`, com o estado `{ tipo: 'fatura'; url; prazo; simulavel }` no cartão pendente com página do provedor ou simulável (no falso, `url` é null e só há o botão de teste); cartão pendente sem nenhum dos dois continua `gerando`. `segundosAteAtualizar`: fatura a cada 10 s.
- `(checkout)/pedido/[id]/page.tsx`: estado `fatura` com o link-botão "Pagar com cartão" (`target="_blank" rel="noopener noreferrer"`, sem mudar a CSP), o prazo e o aviso de que a página se atualiza sozinha; no falso, "Simular pagamento (teste)". Textos de "gerando" e "falhou" conforme a forma.

**Painel** (`apps/painel`)
- `lib/integracoes.ts`: `alterarMetodos(api, provedor, metodos)`, `ROTULO_FORMA_PAGAMENTO` (`Pix`, `Cartão de crédito`), `ordenarMetodos`, `metodosMudaram` e `avisoCartao` na descrição do Asaas; testes em `integracoes.spec.ts`.
- `(painel)/integracoes/integracoes.tsx`: no cartão de cada integração conectada e disponível, o grupo "Formas de pagamento aceitas" com caixas só para `metodosSuportados`, a última marcada não desmarca, "Salvar formas de pagamento" só habilitado com mudança, e no Asaas o aviso "A conta do Asaas precisa ter cartão de crédito liberado." A tela inteira já é só do dono (`integracoes.gerir`); erros passam por `executar`/`tratarFalha` (400 vira a mensagem da API). A descrição do Asaas passa a citar o cartão.

**Semente:** o código já deixa a Aurora com Pix e cartão (4a). Banco local semeado antes da 4a mantém só Pix, porque a semente não mexe numa integração existente: habilite o cartão pelo painel (Integrações → Pagamento de teste).

## Fora do escopo (pendências já registradas)
Parcelamento, checkout transparente, `callback.successUrl`, Turnstile real, estorno pelo painel, conciliação diária, Melhor Envio, fiscal.

## Verificação (18/12/2026)
1. Skill `docker-subir-etapa`: Postgres e Redis.
2. `pnpm turbo run lint typecheck test` em contratos, api, loja e painel: tudo passou. e2e de vitrine, integrações, isolamento e cobrança: 158 de 158 com `--no-file-parallelism`. Em paralelo, a máquina sobrecarregou (tempos esgotados e 500 em testes diferentes a cada rodada, nenhum dos novos).
3. Preview: no painel (dona da Aurora), marcar cartão e salvar; o checkout da loja passou a mostrar Pix e Cartão de crédito sem reiniciar nada. Pedido com cartão → página do pedido em estado fatura (refresh de 10 s, "Simular pagamento (teste)") → "Pagamento confirmado". Com um usuário que não é dono, a tela mostra "Só o dono da loja gerencia integrações".
4. Opcional (usuário): sandbox do Asaas com a chave só no `.env` local, pagar a `invoiceUrl` com o cartão de teste.
5. Agente `seguranca-revisor` antes do commit: **aprovado**, sem achado bloqueante nem importante. Os três menores foram corrigidos: comentário sobre o IP genérico na leitura sem cache, falha ao ler as formas mostra o aviso de pagamento indisponível (com log) em vez da página de erro, e frete e formas lidos em paralelo. Depois, a skill `docker-parar-tudo`.
