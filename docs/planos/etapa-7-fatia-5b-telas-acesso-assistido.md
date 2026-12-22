# Etapa 7, fatia 5b: telas do acesso assistido e histórico do lojista

## Context
A 5a entregou o acesso assistido só na API. Hoje a equipe não tem botão para abrir o painel de uma loja, e o lojista não vê que o suporte entrou, porque `GET /painel/auditoria` não tem tela.

**Resultado esperado:** administrador ou suporte clica em "Acessar painel" no Master, informa o motivo e usa o painel da loja em outra aba, com uma faixa sempre visível, o tempo restante e "Encerrar". Dono e gerente veem tudo no "Histórico".

**Decidido com o usuário em 22/12/2026:**
- Histórico completo, em páginas, com filtro por autor (pessoas da loja, equipe de suporte, sistema).
- As ações das pessoas da loja aparecem **com o nome** (exige migração). A equipe continua só como "Equipe de suporte".
- No acesso assistido, "Conectar" do Melhor Envio **continua disponível, com aviso** sobre a conta errada.

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Abrir a aba | Aba em branco aberta no clique, com `opener = null`; depois da resposta, `location.replace`. Aba bloqueada: erro, sem criar acesso. Falha da API: fecha a aba | Aberta depois da resposta, o navegador a bloquearia. Mesmo padrão de `imprimir()` em `detalhe-pedido.tsx` |
| Endereço | `<painel>/acesso-assistido#loja=…&acesso=…`, apagado da barra ao abrir | O fragmento não vai a servidor nem a log |
| Entrada no painel | Confere com `GET /painel/acesso-assistido` **antes** de guardar qualquer coisa | Um link ruim não altera a aba do lojista |
| Estado na aba | Uma chave no `sessionStorage`, `painel.acesso`, com `{ id, lojaId }`. Com ela, a loja do `x-loja` sai dela, nunca de `painel.loja` | Loja e acesso não se separam. Lojas diferentes ficam em abas diferentes |
| `clienteDaLoja` | Captura o acesso ao ser criado | Uma chamada atrasada, depois de encerrar, não pode sair sem o cabeçalho e valer como a sessão de lojista da mesma pessoa |
| Fim do acesso | 403 com `acesso_assistido_encerrado`, 401 ou tempo esgotado: apaga o estado e recarrega em `/acesso-assistido/fim`. Nunca vai a `/entrar` | `/entrar` é o login do lojista |
| Tempo restante | Novo campo `restanteSegundos`, calculado pelo banco | O relógio do computador pode estar errado |
| Ações do histórico | Lista `ACOES_HISTORICO_LOJA` no contrato, exigida por `registrarAuditoriaLoja`. Na resposta, `acao` segue `string` | Ação nova sem texto na tela vira erro de TypeScript. Registros antigos continuam legíveis |
| Nomes | Função `pessoas_da_loja()`, `SECURITY DEFINER`, sem parâmetros: usa a loja da transação e devolve só id e nome | O papel `app` não lê `usuarios_lojista`, e nenhum erro da API consegue pedir outra loja |

## Passos

0. Copiar este plano para `docs/planos/etapa-7-fatia-5b-telas-acesso-assistido.md`. Skills `docker-subir-etapa` (Postgres e Redis), `novo-campo-ponta-a-ponta` e, para a função do banco, `nova-tabela-multitenant` (RLS e isolamento).

### Parte A: acesso assistido (primeiro commit)

1. **Contrato e API**
   - `packages/contratos/src/acesso-assistido/acesso-assistido.ts`: `restanteSegundos` (inteiro, mínimo 0) em `acesso`.
   - `master-acesso/acesso-assistido.service.ts`, `consultar()`: calcular no SQL, a partir de `expira_em - now()`.

2. **Cliente comum** (`packages/ui/src/painel/api.ts`): opções `lerAcessoAssistido` (envia `CABECALHO_ACESSO_ASSISTIDO`) e `aoAcessoEncerrado` (403 que passa em `acessoAssistidoEncerradoSchema`). Outros 403 seguem como hoje. O cliente do Master não usa nenhuma das duas.

3. **Master**
   - `NEXT_PUBLIC_PAINEL_URL` em `apps/master/.env.example` (`http://localhost:3001`). Sem ela, a ação mostra erro e não cria acesso.
   - `lib/lojas.ts`: `acessar: pode('lojas.acessar')` em `acoesDaLoja`, em qualquer status. `lib/textos.ts`: `ROTULO_MOTIVO_ACESSO`.
   - `lib/acesso-assistido.ts` (novo): monta o endereço e cuida da aba.
   - `lojas/detalhe/acessar-painel.tsx` (novo; `detalhe-loja.tsx` já é grande): seção com `Confirmacao`, motivo obrigatório e chamado opcional, validados por `iniciarAcessoAssistidoEntradaSchema`. O texto diz que vale 60 minutos, que cada passo fica registrado, que o lojista vê no histórico e que um acesso anterior da pessoa a essa loja é encerrado.

4. **Painel: sessão**
   - `lib/acesso-assistido.ts` (novo): ler (validando os UUIDs), guardar e apagar o estado; ler o fragmento; ir para a tela de fim.
   - `lib/api.ts`: ligar `api` e `clienteDaLoja` às opções novas. Com acesso, `pedirEntrada` leva à tela de fim. `iniciarSaida` também apaga o acesso.
   - `lib/sessao.tsx`: com acesso, carregar `GET /painel/acesso-assistido` no lugar de `/painel/auth/sessao`. `Sessao` vira união: `tipo: 'lojista'` (usuário, papel, lojas, sair, trocar loja) ou `tipo: 'equipe'` (acesso). `pode` usa as `permissoes` recebidas. Ignora `?loja=` e não mostra a tela "Loja suspensa".

5. **Painel: telas**
   - `app/acesso-assistido/`: entrada. Lê o fragmento uma vez (padrão de `retorno.tsx`, por causa do modo estrito), confere, guarda e abre `/produtos`. 401: "Entre no Master e tente de novo". 403: acesso terminado. Falha de rede: "Tentar de novo".
   - `app/acesso-assistido/fim/`: diz se foi encerrado, se o tempo acabou ou se a sessão do Master terminou, e que dá para fechar a aba.
   - `componentes/faixa-acesso.tsx`, dentro do topo fixo: "Acesso de suporte", loja, selo "Suspensa" se for o caso, minutos restantes e "Encerrar". Aviso ao leitor de tela só na entrada e aos 5 minutos finais. O tempo sai de `Date.now()` contra o fim calculado ao receber a resposta, para resistir a aba em segundo plano.
   - "Encerrar" confirma antes ("O que não foi salvo se perde"). Se a API não confirmar, mostra o erro e continua na tela.
   - `moldura.tsx`: sem "Trocar loja", "Minha conta" e "Sair" no acesso. `/conta` aberta direto mostra um aviso. `/entrar` com acesso na aba volta a `/produtos`.
   - `cartao-integracao.tsx`, `FormularioAutorizacao`: aviso de que a autorização vale para a conta aberta neste navegador e precisa ser a do lojista.

### Parte B: histórico (segundo commit)

6. **Contrato** (`packages/contratos/src/auditoria/auditoria.ts`)
   - `ACOES_HISTORICO_LOJA` e `AcaoHistoricoLoja`, incluindo `envio.${EstadoEnvio}`.
   - Consulta: `paginacaoConsultaSchema` mais `autor` opcional. Resposta: `listaPaginadaSchema`. Registro: `autorNome` (ou `null`), só para pessoas da loja.

7. **Banco**: migração `0043_pessoas_da_loja` com a função, no molde de `0036_membro_para_aviso.sql` (dono `resolvedor_acesso`, `search_path` fixo, `REVOKE` de `PUBLIC`). `EXECUTE` só para `app`. Sem loja na transação, não devolve nada.

8. **API**
   - `infra/auditoria/auditoria.ts`: `registrarAuditoriaLoja` aceita só `AcaoHistoricoLoja`; ajustar os auxiliares que recebem `acao: string` (integrações, imagens da loja).
   - `painel-loja.service.ts`: página, total, filtro por `ator_tipo` e ordem por `criado_em` e `id`, com os nomes na mesma transação. O detalhe (`/auditoria/:id`) também traz o nome.

9. **Tela** `app/(painel)/historico/`, no menu com `auditoria.ler` (dono, gerente e equipe)
   - Quando, quem e o quê, com `ListaCartoes`, `Paginacao` e o filtro. Mudar o filtro volta à página 1.
   - `lib/historico.ts`: `Record<AcaoHistoricoLoja, string>` com os textos; ação desconhecida vira "Alteração na loja".
   - `acesso_assistido.alteracao`: a área sai da rota em `alvo` ("Alteração em Produtos"), sem mostrar a rota. Consultas por `POST` (opções e impressão da etiqueta) têm texto próprio, para não parecerem mudança.
   - Link só para pedido e produto, a partir de `alvo` ou de `recurso` com UUID válido. Nenhum outro campo de `dados` aparece.
   - Pessoa sem nome (não está mais na loja): "Pessoa sem acesso à loja hoje".

### Fechamento de cada parte

10. Testes, `seguranca-revisor` antes do commit, commit e, no fim da parte B, `docker-parar-tudo`. Atualizar a decisão 0011 (fatia 5b, limites e o que a 5a deixou pendente) e a 0002 (rota, função e pendência da faixa).

## Testes
- **Unidade, `ui`:** cabeçalho enviado só com acesso; 403 encerrado chama o tratamento, e 403 comum não.
- **Unidade, painel:** estado inválido é ignorado; a loja vem do acesso; `clienteDaLoja` mantém o acesso depois de apagado; 401 com acesso vai ao fim, sem ele a `/entrar`; textos e links do histórico.
- **Unidade, Master:** `acessar` por papel e status; endereço montado; aba bloqueada não chama a API; falha fecha a aba; o cliente nunca envia `x-loja` nem `x-acesso-assistido`.
- **E2e da API:** `restanteSegundos` entre 0 e 3600; páginas sem repetir nem pular registros de mesma data; filtro por autor; nome do lojista presente e nada da pessoa da equipe na resposta.
- **Isolamento:** `pessoas_da_loja()` só devolve a loja da transação, nada sem loja, e os outros papéis não a executam. Pessoa com vínculo em duas lojas não expõe a outra.
- Ajustar os testes que contam com os 50 registros (`api.e2e.spec.ts`, `acesso-assistido.e2e.spec.ts`).

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]`, `pnpm format:check` e os e2e de `test/master/acesso-assistido`, `test/isolamento` e `test/painel-loja`.
2. No navegador, com API, `master` e `painel` do `.claude/launch.json` e os dados de exemplo. O login do Master pede o segundo fator: se não houver conta de teste pronta, o usuário entra.
   - Acessar a Aurora, mudar um produto e encerrar. Entrar como dono e conferir o histórico, os nomes, o filtro e as páginas.
   - Aurora e Brisa em duas abas; uma loja suspensa; a mesma pessoa com sessão de lojista em outra aba.
   - Encurtar `expira_em` no banco local e ver o aviso dos 5 minutos e a tela de fim. Sair do Master com a aba aberta.
   - Celular (375 px), teclado e tema escuro.

## Limites a registrar na 0011
- Abrir um link em nova aba pode não levar o acesso, conforme o navegador: a aba nova pede o login do lojista.
- Quando o tempo acaba, o que não foi salvo se perde. A faixa avisa 5 minutos antes.
- Fechar a aba sem "Encerrar" deixa o acesso aberto até vencer ou até a pessoa sair do Master.
- Escritas que já auditam aparecem duas vezes no histórico (limite da 5a).
- O filtro por autor não tem índice próprio: rever se o histórico de uma loja ficar muito grande.
- **Deploy:** migração `0043`, API, painel e, por último, o Master, com `NEXT_PUBLIC_PAINEL_URL` no build. A resposta de `/painel/auditoria` muda, mas nenhuma tela a usava.

## Fora do escopo
Tela de auditoria no Master, aviso por e-mail ao lojista, renovação do acesso e gestão das pessoas da loja.
