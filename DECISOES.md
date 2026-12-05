---
title: Decisões do simulador de gateway AmploPay
date: 2026-12-02
status: active
tags: [decisoes, arquitetura, teste-tecnico, amplopaysim]
---

> [!note] 
> Os textos são gerados com apoio de IA para melhorar a experiência de leitura e revisão. **Todo o conteúdo foi revisado e corrigido por Cauan Lagrotta**

# DECISOES.md — justificativa de todas as decisões

> [!tip] TL;DR
> Este documento registra **por que** cada escolha do simulador foi feita —
> arquitetura, stack, processo de entrega e escopo. Ele cresce a cada fase:
> toda decisão nova entra aqui antes (ou junto) do código.

## Público

Para quem revisar este repositório (revisor técnico e call de apresentação):
você consegue avaliar a solução sabendo **o que foi escolhido, o que foi
rejeitado e por quê**, sem precisar perguntar na call.

Cada decisão tem a mesma estrutura: **Decisão → Por quê → Alternativas
consideradas → Consequência**.

---

## 1. Monorepo com npm workspaces em vez de microsserviços independentes

**Decisão:** todo o simulador vive em **um único repositório**, dividido em
quatro workspaces (`backend`, `provider`, `webhook-receiver`, `frontend`),
cada um um processo Node separado.

**Por quê:**

- A instrução de entrega é **abrir um PR neste repositório com a solução**.
  Um PR = um repositório. Microsserviços em repositórios independentes
  gerariam múltiplos PRs, e o revisor não conseguiria avaliar o sistema inteiro
  de uma vez.
- O desafio roda **na minha máquina, de graça, sem provedor real**. Não há
  escala, equipe de plataforma nem deploys independentes que justifiquem o
  custo de repositório/CI/pipeline por serviço.
- Um `git clone` + `npm install` + `npm run dev` sobe **o sistema inteiro**.
  O revisor não precisa montar quatro ambientes para ver o caminho do dinheiro.
- O **diff da entrega é atômico**: backend, provedor, receptor, frontend e
  documentação mudam juntos e são revisados juntos.

**Alternativas consideradas:**

| Alternativa | Por que ficou de fora |
|---|---|
| Microsserviços em repositórios separados | Impossível entregar como um PR; sobre-carrega o teste em DevOps sem medir conhecimento de pagamentos |
| Tudo em um processo só | Misturaria gateway, provedor e receptor — justamente as fronteiras que o teste pede para demonstrar |
| Monorepo com Turborepo/pnpm | Ferramenta extra sem ganho em 4 workspaces; npm já vem com Node |

**Consequência:** mantemos **separação lógica real** — quatro processos,
quatro portas, contratos HTTP entre eles — com o custo operacional de um
repositório só. É um "monorepo de processos", não um monólito.

---

## 2. Entrega numa branch `cauan-lagrotta` deste repositório

**Decisão:** a solução vive na branch **`cauan-lagrotta`**, aberta a partir de
`main`, entregue via PR.

**Por quê:**

- Segue o padrão `firstname-lastname` em kebab-case descrito em
  `fitcultural/PADROES-DE-ENTREGA.md`: a branch leva o nome de quem entrega
  para **facilitar o lado de quem revisa** — identificação imediata, entrega
  separada por branch, rastreio no fluxo de PRs.
- O nome na branch é **identificação de entrega**, não alteração de autoria:
  os commits continuam com o autor real (CauanLagrotta) no Git.

**Alternativas considerada:** branch `solucao`, `feat/simulador` ou direto em
`main` — todas pioram a identificação de quem revisar ou violam o padrão de
não empurrar direto na default.

**Consequência:** um PR `cauan-lagrotta` → `main` com todo o trabalho, histórico
limpo por fase.

---

## 3. Padrão de commit: Conventional Commits em inglês, imperativo

**Decisão:** formato `<tipo>: <descrição no imperativo>`, em inglês, com
tipos `feat`, `fix`, `docs`, `test`, `chore`, `refactor`.

**Por quê:** mesmo padrão de `fitcultural/PADROES-DE-ENTREGA.md` — escaneável
na lista de commits e consistente com o restante das entregas.

**Consequência:** o histórico conta uma mudança por commit; o diff do PR é
fácil de seguir na call.

---

## 4. Node.js + Express + TypeScript no backend

**Decisão:** `backend`, `provider` e `webhook-receiver` em **Node.js + Express +
TypeScript**, executados com `tsx` (sem etapa de build no dev).

**Por quê:**

- O `ENUNCIADO.md` do desafio sugere explicitamente **Node (Express ou Fastify)** —
  escolha alinhada ao enunciado e ao meu dia a dia.
- **TypeScript** trava contratos entre gateway, provedor e receptor: o corpo de
  um webhook e o payload de uma cobrança viram tipos, não interpretação livre.
- **Express** é a menor fronteira HTTP possível para o que o teste pede:
  rotas, middlewares e tratamento de erro sem framework desnecessário.
- `tsx` elimina o passo de build durante o desenvolvimento — o ciclo
  "mexeu, salvou, testou" fica curto.

**Alternativas consideradas:**

| Alternativa | Por que ficou de fora |
|---|---|
| Fastify | Também valia; Express é mais conhecido e suficiente para a carga do teste |
| Python + FastAPI | Válida pelo `ENUNCIADO.md`, mas quebraria a homogeneidade de stack com o frontend e o reuso de tipos |
| JavaScript puro | Perde a validação de contrato entre os serviços, que é parte do que se quer demonstrar |

**Consequência:** um `tsconfig.base.json` único, `strict`, compartilhado pelos
três serviços de backend.

---

## 5. React + Vite + TypeScript no frontend

**Decisão:** frontend em **React 19 + Vite + TypeScript**, scaffolding do
template oficial `react-ts`.

**Por quê:**

- O `ENUNCIADO.md` permite "HTML + JS puro ou React com Vite" — React com Vite foi a
  sugestão do enunciado.
- Três telas com estado (checkout, painel, suporte) e linha do tempo dinâmica
  beneficiam-se de componentização; JS puro viraria manipulação manual de DOM.
- Vite dev sobe em milissegundos e tem proxy para o backend — encaixa no
  "3 comandos para subir".

**Consequência:** o frontend fala com o gateway em `/api/*` (proxy do Vite →
`localhost:3000`), sem CORS no desenvolvimento.

---

## 6. Tailwind CSS puro, sem shadcn/ui

**Decisão:** estilo com **Tailwind v4** (plugin `@tailwindcss/vite`) e
componentes escritos à mão.

**Por quê:**

- Visual de painel operacional (tabelas, badges, linha do tempo) é simples de
  montar com utilitários; shadcn traria ~30 arquivos de dependência para um
  teste que avalia caminho do dinheiro, não biblioteca de UI.
- Zero configuração extra: v4 usa `@import "tailwindcss"` e o plugin do Vite.

**Alternativas considerada:** shadcn/ui (bonito, mas setup e peso maiores),
CSS puro (mais verboso para estados/badges).

**Consequência:** responsabilidade de acessibilidade (contraste, focus ring,
labels) é toda minha — sem component library puxando defaults.

---

## 7. Prisma + SQLite como banco

**Decisão:** persistência em **SQLite via Prisma ORM**, arquivo único
(`*.db`, ignorado no Git).

**Por quê:**

- O `ENUNCIADO.md` exige **tudo local e gratuito, sem instalar nada** — SQLite é um
  arquivo.
- **Prisma** dá migração versionada (`prisma migrate`), tipos gerados do
  modelo para o TS e `db push` rápido em dev — sem servidor de banco.
- O teste pede **lançamentos imutáveis, linha do tempo e idempotência**: o
  modelagem relacional do Prisma deixa isso explícito no schema.

**Alternativas considerada:** better-sqlite3 com SQL puro (menos camada, mas
migração e tipos na mão); Drizzle (mais perto do SQL, menos tooling de
migração pronta).

**Consequência:** o schema do Prisma vira a **fonte da verdade do modelo de
dados**; o arquivo do banco nunca entra no commit.

---

## 8. Provedor falso como aplicação Express separada (porta 4001)

**Decisão:** o provedor (papel de banco/adquirente) é um **processo próprio**,
com painel de controle (aprovar, recusar, atrasar, timeout, 500).

**Por quê:**

- O teste pede botões de falha **incluindo timeout de verdade** — só é fiel se
  o provedor puder **segurar a resposta** por mais tempo que o limite do
  gateway, o que exige um processo independente.
- Fronteira real: o gateway só fala HTTP com ele, como falaria com uma
  adquirente. Não existe chamada in-process "de facilitidade".
- Ligar/desligar e reiniciar o provedor sem derrubar o gateway.

**Consequência:** o gateway tem um cliente HTTP com timeout próprio; os modos
de falha são configuração do provedor, não mock no meio do código do gateway.

---

## 9. Receptor de webhook do produtor como aplicação separada (porta 4002)

**Decisção:** o "servidor do produtor" é um app pequeno e separado, com
botão **ligar/desligar** e modos de resposta (200, 301, 500, lento).

**Por quê:**

- O **Caso C** exige provar que o gateway trata produtor fora do ar —
  simulável só com um processo que pode recusar conexão de verdade.
- Mostrar na tela de suporte as **tentativas de webhook** exige que o receptor
  registre o que recebeu (e o que não recebeu, quando desligado).

**Consequência:** o receptor é também a "prova" do caso C: log de eventos,
histórico de tentativas vindo do gateway e controle de estado.

---

## 10. Portas fixas

| Processo | Porta | Por quê |
|---|---|---|
| gateway (`backend`) | 3000 | padrão de dev Node; alvo do proxy do Vite |
| provedor (`provider`) | 4001 | faixa 4xxx = serviços auxiliares, longe do front |
| receptor (`webhook-receiver`) | 4002 | vizinho do provedor, mesma faixa |
| frontend (Vite) | 5173 | padrão do Vite |

**Consequência:** nenhuma porta em conflito com outros projetos locais; tudo
declarado nos scripts `dev` e verificável com um `curl /health`.

---

## 11. Testes com Vitest + supertest

**Decisão:** suíte de testes de API em **Vitest** com **supertest** (app
Express exportado, sem subir porta em teste).

**Por quê:**

- As regras centrais do teste (idempotência, transições de status, assinatura
  HMAC, retry de webhook) são **comportamento de API** — testável ponta a ponta
  em memória.
- Vitest compartilha a configuração de TS do ecossistema Vite/ESM sem setup
  extra.

**Consequência:** `npm run test` roda nos workspaces; nenhum teste roda em
porta real em CI/local.

---

## 12. Dinheiro sempre em inteiro (centavos)

**Decisão:** todo valor monetário é `number` **inteiro em centavos**
(R$ 19,70 → `1970`), inclusive em API, banco e front.

**Por quê:**

- Exigência explícita do `ENUNCIADO.md` — e é a prática correta: `float` em dinheiro
  gera erro de arredondamento (0.1 + 0.2 ≠ 0.3).
- Um inteiro elimina toda a discussão de precisão decimal do caminho inteiro
  da simulação.

**Consequência:** formatar para real só na exibição (`Intl.NumberFormat`),
nunca no cálculo.

---

## 13. Escopo: mínimo primeiro (etapas 1–3 + casos A e C), depois 4 e 5

**Decisão:** entregar primeiro **cobrança → pagamento/provedor → webhook +
tela de suporte + casos A e C**; em seguida **saldo/taxas (4) e saque (5) +
caso B**.

**Por quê:**

- O `ENUNCIADO.md` define etapas 1–3 + suporte + casos A e C como **obrigatório** e
  4–5 + caso B como **desejável** — priorizar o obrigatório reduz risco de
  entrega parcial.
- A tela de suporte (nota maior no gabarito de avaliação) depende das etapas
  1–3, não de saldo/saque.

**Consequência:** se o tempo apertar, a entrega continua completa no mínimo;
as etapas 4–5 entram como incremento sobre base sólida.

---

## 14. `ESPECIFICACAO.md` antes do código

**Decisão:** as **15 respostas** (3 por etapa) são escritas e revisadas
**antes** de programar; mudanças de resposta durante a implementação são
registradas no próprio documento.

**Por quê:** é exigência do `ENUNCIADO.md` ("escreva antes de programar") e alinha
implementação com raciocínio — a call pergunta o "porquê" das decisões.

**Consequência:** o código implementa a especificação; divergências viram
nota de mudança, não silêncio.

---

## 15. Idiomas

**Decisão:** código, nomes de variáveis e mensagens de commit **em inglês**;
documentação (`ESPECIFICACAO.md`, `DECISOES.md`, `casos/`, `LEIAME.md`) **em
pt-BR**.

**Por quê:** código em inglês é padrão de mercado e evita mistura em
identificadores; a documentação é lida pelo avaliador em pt-BR.

---

## 16. Tudo local, sem Docker, sem serviço externo

**Decisão:** nenhum container, provedor real, chave, senha ou dado real.
Nomes, CPFs e e-mails são inventados.

**Por quê:** regra do desafio ("tudo local e gratuito") e segurança — nada de
credencial em repositório ou log.

**Consequência:** o único pré-requisito é **Node.js ≥ 20** instalado.

---

## 17. HMAC-SHA256 e `Idempotency-Key` (previsto — detalhado na especificação)

**Decisão:** webhooks assinados com **HMAC-SHA256** em header `X-Signature`
(segredo compartilhado) e rotas de cobrança/saque com header **`Idempotency-Key`**.

**Por quê:** é o padrão de mercado (Stripe, adquirentes) citado nas referências
do `ENUNCIADO.md`; resolve, respectivamente, "evento é do gateway?" e "clique duplo /
retry não cria cobrança/saque duplicado".

**Consequência:** implementado nas etapas 1, 3 e 5 — as respostas completas
ficam no `ESPECIFICACAO.md`.

---

## 18. Formatação e lint alinhados à regras que eu já utilizo

**Decisão:** Prettier com `printWidth 120`, `tabWidth 4`, `trailingComma es5`,
`singleQuote false`, `endOfLine lf`, `arrowParens always` ESLint com `no-console` (warn),
`complexity` 10, `no-return-await` e `import/no-cycle` (error).

**Por quê:** o review pré-commit apontou divergência entre a config inicial e a
regra de qualidade do padrão da casa — alinhar evita achado e a config passa a
ser a mesma que eu defenderia em produção.

**Exceção documentada:** `console.log`/`console.error` **no boot** dos três
serviços locais (override no `eslint.config.mjs`) — sem biblioteca de log neste
escopo e a regra prevê `Util.info/error` do heimdall, que não existe aqui.

**Consequência:** `npm run lint` roda ESLint na raiz **e** `oxlint` no
frontend (cada workspace tem seu gate).

---

## 19. `/health` testado nos três serviços

**Decisão:** `backend`, `provider` e `webhook-receiver` têm teste supertest do
`/health` (+ 404 JSON), mesmo padrão nos três.

**Por quê:** achado do review — só o backend tinha teste; contrato de erro
JSON também era inconsistente (só o backend respondia 404 em JSON).

**Consequência:** `npm test` roda 8 testes nos 3 workspaces de backend.

---

## 20. Enunciado do template renomeado para `ENUNCIADO.md`

**Decisão:** o arquivo `readme.md` do template (enunciado do desafio) foi
renomeado para **`ENUNCIADO.md`**, sem alterar o conteúdo. O `README.md` deste
repositório é o nosso deliverable ("README próprio de no máximo 3 comandos").

**Por quê:**

- `README.md` é o arquivo que **GitHub e qualquer editor renderizam como
  entrada do repositório** — manter o enunciado com o nome `readme.md` faria
  dois arquivos que diferem **só na maiúscula** competirem pelo mesmo papel.
- Em sistemas **case-insensitive** (macOS usa `core.ignorecase=true`), dois
  caminhos que diferem só em maiúscula **conflitam no checkout**: um
  sobrescreve o outro ou o `git add` falha — o revisor poderia nem ver um dos
  arquivos.
- `ENUNCIADO.md` resolve a colisão **mantendo o conteúdo original intacto** —
  o enunciado continua acessível para referência durante a call.

**Alternativas consideradas:**

| Alternativa | Por que ficou de fora |
|---|---|
| Manter os dois como estão | Risco de conflito de checkout em macOS e de o GitHub renderizar o enunciado no lugar do nosso README |
| Apagar o enunciado | Perde a referência local do desafio (regras, prazos, CASOS.md) |
| Mover para `docs/enunciado.md` | Também funciona, mas `ENUNCIADO.md` na raiz é mais visível e o diff de rename é mínimo |

**Consequência:** o diff do PR mostra um rename puro (sem mudança de
conteúdo); o nosso `README.md` é inconfundível como ponto de entrada.

---

## 21. Prisma 7 com adapter `better-sqlite3` e `prisma.config.ts`

**Decisão:** o cliente Prisma roda com o **driver adapter
`@prisma/adapter-better-sqlite3`** (engine JS, sem binário Rust) e a
conexão vive no **`prisma.config.ts`** — não no `schema.prisma`.

**Por quê:**

- O Prisma 7 (versão resolvida pelo `npm install`) **removeu** `url` do
  bloco `datasource` e o carregamento automático de `.env`: a API nova
  exige `prisma.config.ts` com `import "dotenv/config"` e `datasource.url`.
  Adotei a API atual em vez de fixar uma versão antiga — menos dívida para
  explicar na call.
- O adapter `better-sqlite3` é síncrono, rápido e o oficial da Prisma para
  SQLite; roda em arquivo local, sem servidor.

**Consequência:** `DATABASE_URL="file:./dev.db"` fica no `backend/.env`
(local, **não é segredo** — só um caminho de arquivo; versionamos o
`.env.example`) e o `src/db.ts` resolve o caminho absoluto a partir do
diretório do backend (independe do cwd de quem sobe o serviço).

---

## 22. `String` para status e payloads em vez de `enum`/`Json`

**Decisão:** no schema, `status`, `method` e tipos de evento são `String`
com os valores documentados em comentário; payloads são `String` com JSON
serializado.

**Por quê:** **SQLite não suporta `enum` nem `Json` no Prisma** — as duas
features caem em outros providers. A validação dos valores fica na
aplicação (transições de status implementadas nas fases 1–5) e o índice/
`UNIQUE` continua valendo para `String`.

**Consequência:** o schema é portável e a regra de domínio (quais status
existem) vive no código validado por teste, não escondida no DDL.

---

## 23. Seed idempotente + `db:init` como único passo de banco

**Decisão:** `npm run db:init -w backend` cria o `.env` se faltar, roda
`prisma generate`, `prisma migrate deploy` e o **seed idempotente**
(upsert por `slug`) com três produtores fictícios: **Loja Ana**, **Rafa
Cursos** e **Duda Infoprodutos** — os protagonistas do `CASOS.md`.

**Por quê:**

- O seed usa upsert: rodar duas vezes não duplica — teste de sanidade
  barato e seguro em demo.
- Os produtores já nascem com webhookUrl/segredo/taxa dos casos, então as
  fases seguintes (casos A/B/C) têm dado pronto sem gambiarra.
- Um único comando de setup elimina a sequência "lembra de fazer migrate,
  depois seed" — entra no README com 3 comandos.

**Consequência:** os segredos HMAC do seed são **fictícios e declarados
como tal** (`whsec_*_ficticio_nada_real`) — nenhum segredo real no repo.

> [!note] Dois pontos fechados pelo review da Fase 2
> - **Sem coluna `currency`:** o simulador é BRL-only e a decisão 12 já
>   define centavos como unidade; moeda fixa `BRL` documentada aqui em vez
>   de coluna redundante em toda tabela.
> - **`LedgerEntry` sem `updatedAt`** (append-only) é garantido pela
>   **camada de serviço** — o schema não impede `update`/`delete` via
>   Prisma; a imutabilidade será exercitada por teste nas fases 4–5.

---

## 24. `Idempotency-Key` e `X-Producer-Slug` obrigatórios no `POST /charges`

**Decisão:** o header `Idempotency-Key` é **obrigatório** (400 sem ele) e o
produtor vem no header `X-Producer-Slug` (404 se o slug não existir).

**Por quê:** sem chave não existe retry seguro — a E1Q3 é o coração do
fluxo ("clicou 2x nunca vira cobrança dupla") e uma chave opcional deixaria
o cliente sem garantia sem perceber. O slug identifica **quem** cria a
cobrança (a tabela `Charge` tem FK obrigatória para `Producer`); no simulador
não há login, então o header é o substituto honesto de um token.

**Consequência:** quem chama a API precisa dos dois headers em todo POST;
os testes de contrato cobrem os 400/404.

---

## 25. Criação responde 201; replay de idempotência responde 200

**Decisão:** cobrança nova → **201**; mesma chave + mesmo payload → **200**
com o corpo original gravado (mesmo `id`), conforme a E1Q3. Chave repetida
com payload diferente → **409** `idempotency_conflict`; registro preso sem
resposta → **409** `request_in_progress` com `Retry-After`.

**Por quê:** 201 distingue "criou" de "devolveu o que já existia" — o
produtor que loga status HTTP enxerga a diferença. O registro "preso" é
defesa para o caso de o primeiro pedido morrer no meio (com a transação
atômica da decisão 28 não deveria ocorrer).

---

## 26. Código Pix em formato EMV com CRC16 real (fictício)

**Decisão:** o `pixCode` usa o layout EMV do Pix verdadeiro (TLVs `00`, `26`,
`52`…`63`) com chave Pix = `id` da cobrança e **CRC16-CCITT-FALSE** calculado
sobre o payload inclusive do tag `63`. Pix expira em **30 minutos**
(`expiresAt`), cartão não expira.

**Por quê:** Um código com estrutura
real e checksum conferível (`crc16("123456789") = 29B1`, vetor de referência
no teste) é melhor que uma string arbitrária, e continua 100% fictício:
não dá para pagar nada com ele. Cartão não tem prazo de pagamento (aprovação
é na hora), então sem `expiresAt`.

**Consequência:** o `EXPIRADO` só se aplica a Pix; quem dispara a expiração
(filtro periódico) entra nas fases do saldo/consulta.

---

## 27. Shape de erro único: `{ error: { code, message, details? } }`

**Decisão:** toda resposta de erro do gateway segue
`{ error: { code, message, details? } }` (`details` só na validação, com
campo e mensagem por item). Substitui o `{ error: "not_found" }` antigo.

**Por quê:** um contrato único de erro permite tratar por `code` no cliente
e no teste, sem parsing de mensagem. Nenhum erro vaza stack/SQL — 500
genérico com log só no servidor (regra de segurança).

---

## 28. Idempotência atômica: cobrança + registro + linha do tempo numa transação

**Decisão:** `POST /charges` grava `Charge` + `IdempotencyRecord` +
`TimelineEvent` numa **única transação**; a resposta original já é montada
antes (o `id` é gerado no gateway), então o registro nasce completo.

**Por quê:** dois inserts separados criariam janela visível (cobrança sem
registro de idempotência = retry duplicava). Com transação, o estado
"processando" é observável só se o processo morrer no meio — e o caminho
`request_in_progress` existe justamente para esse caso, testado com o
registro plantado manualmente. Em corrida real (duas requisições iguais), o
`UNIQUE` da chave decide: o perdedor lê a resposta do vencedor e devolve
replay.

---

## 29. Chave de idempotência escopada por produtor e endpoint

**Decisão:** a chave gravada no banco é a **efetiva**
`${producerId}:${entityType}:${key}` (função `effectiveIdempotencyKey`), não a
chave crua do header. O `GET /charges/:id` também exige `X-Producer-Slug` e
só devolve cobrança do próprio produtor (id de outro produtor → 404, sem
revelar que existe).

**Por quê:** revisão da Fase 3 encontrou (e reproduziu) replay cruzando
produtores — mesma chave vinda de outro produtor devolvia a cobrança **e o
PII do comprador** de terceiro (regra 17: chave nunca colide entre tenants).
Escopar por `entityType` já prepara a Fase 5, que reusará a mesma tabela de
idempotência para saques. O ownership no GET fecha o mesmo buraco na
consulta.

**Consequência:** sem migração (a chave efetiva cabe no `@id`/`@unique`
existentes); quem chama a API continua vendo a chave crua no header — a
composição é interna.

---

## 30. Teto de `amount`: R$ 1.000.000,00 (100.000.000 centavos)

**Decisão:** `amount` aceita inteiro de 1 a `100_000_000` centavos
(`MAX_AMOUNT_CENTS`), validado com `Number.isSafeInteger`.

**Por quê:** revisão da Fase 3 mostrou que `Number.isInteger` sozinho deixa
passar `10^16`, que estoura o `INTEGER` do SQLite e virava **500** em vez de
400 — e `9×10^15` passava reto (Pix de R$ 90 trilhões). O teto de R$ 1 milhão
é uma regra de negócio fictícia razoável para produto digital no simulador;
em produção seria configurável por produto/produtor.

**Consequência:** acima do teto → 400 `validation_error` com `details` (não
é erro do gateway). Pendência conhecida: o caminho do **500 genérico**
(`app.ts`, defesa final) segue sem teste automatizado — verificação manual
na revisão; o ramo é trivial.

---

## 31. Registro no provedor na criação da cobrança (antes de persistir)

**Decisão:** o `POST /charges` chama `POST /payments` do provedor **antes** do
`INSERT` da cobrança; a resposta decide o estado de nascimento:

| Resposta do provedor | Status de nascimento | `providerRef` |
|---|---|---|
| `approved` (cartão) | `PAGO` (+ `paidAt`) | id da cobrança |
| `rejected` (cartão) | `RECUSADO` (+ motivo) | id da cobrança |
| `pending` (Pix) | `PENDENTE` | id da cobrança |
| timeout / 5xx / sem conexão | `AGUARDANDO_RESPOSTA` | `null` |

Cobrança + eventos de linha do tempo + resposta da idempotência nascem numa
única transação depois do registro. Idempotência é checada **antes** da chamada
— replay/conflito nunca toca o provedor.

**Por quê:** a Etapa 2 exige que cartão seja síncrono (aprovado/recusado na
mesma chamada) e Pix nasça pendente; decidir o estado antes do INSERT evita
janela em que a cobrança existe mas o provedor ainda não foi consultado.

**Consequência:** quem perde a corrida de `Idempotency-Key` pode deixar um
pagamento órfão no provedor (o `chargeId` perdedor nunca vira cobrança) —
inofensivo no simulador. `timeout`/`error500` do painel valem para **Pix e
cartão**; em Pix o botão "pagar Pix" (ou `decide`) é que gera o callback.

---

## 32. Timeout do provedor vira `AGUARDANDO_RESPOSTA`, nunca `FALHOU` na hora

**Decisão:** sem desfecho do provedor (timeout, 5xx, conexão recusada) a
cobrança nasce/vira `AGUARDANDO_RESPOSTA`. O desfecho fecha por **consulta**
(`POST /charges/:id/check`, sob demanda) ou pelo **callback** do provedor:
`approved` → `PAGO`, `rejected` → `RECUSADO`, e `unknown` (provedor respondeu
404 — não tem a transação) → `FALHOU` quando o status é
`AGUARDANDO_RESPOSTA` (aí sim é perda definitiva de pista), ou só evento de
evidência `charge.provider_unknown` caso contrário. Falha de transporte na
consulta (`unreachable`) não fecha nada — ver DECISOES 36.

**Por quê:** E2Q2 — timeout é "não sei", não "deu errado"; o provedor pode ter
efetivado antes da conexão cair (Caso B). `FALHOU` mentiria ao produtor e
convidaria a reprocessar pagamento já feito. O `check` exige
`X-Producer-Slug` com o mesmo ownership do `GET`.

---

## 33. Callback do provedor: dedup por `event_id` na mesma transação dos efeitos

**Decisão:** `POST /provider-callbacks` recebe
`{ eventId, type, chargeId, amount }`. O `INSERT` do `ProviderCallback`
(`eventId @unique`) corre **na mesma transação** da transição de status e do
evento de linha do tempo; aviso repetido → conflito no UNIQUE → **200
`{ duplicate: true }`** sem efeito. `applied: false` (200) quando a transição é
proibida pelo grafo (segundo aviso de cobrança já `PAGO`) — o event_id ainda é
gravado como prova. Valor divergente → registro como prova
(`processedAt: null`) + evento `charge.callback_ignored` + **409**. Cobrança
desconhecida → grava mesmo assim + 404. Corpo inválido → 400 com `details`.

**Por quê:** E2Q3 — efeitos do aviso atômicos com o dedup; entrega é
at-least-once, efetivo é exactly-once. **Sem assinatura HMAC** neste sentido:
é tráfego local gateway↔provedor (a assinatura HMAC é Etapa 3, gateway→produtor).

---

## 34. Expiração do Pix: varredura sob demanda + `PIX_EXPIRES_MINUTES`

**Decisão:** `PENDENTE` com `expiresAt` vencido vira `EXPIRADO` quando o
`GET /charges/:id` ou o `check` enxerga a cobrança (`expireChargeIfDue`) — sem
timer em background. A janela é `PIX_EXPIRES_MINUTES` (default **30**; `0` =
nasce vencida, para reproduzir o Caso A sem esperar), lida por chamada.

**Por quê:** timer oculto cria efeito colateral difícil de testar e de
demonstrar; varredura sob demanda é determinística e a tela de suporte (Fase 7)
pode forçar a leitura. `EXPIRADO → PAGO` continua aberto para confirmação
tardia do Pix (fecha o Caso A).

---

## 35. Replay devolve a resposta original gravada; estado atual é o `GET`

**Decisão:** o replay de idempotência (200) devolve o corpo gravado na criação
(estado no momento do 201), não re-consulta o banco nem o provedor. Quem quer o
estado atual usa `GET /charges/:id`.

**Por quê:** semântica canônica de idempotência (replay = a mesma resposta);
evita que a resposta mude de "conteúdo" entre chamadas com a mesma chave.

---

## 36. `check` distingue "não existe" de "não respondeu"; transição com CAS

**Decisão:** a consulta ao provedor devolve cinco desfechos — `approved`,
`rejected`, `pending`, `unknown` (HTTP 404: sem a transação) e
`unreachable` (timeout, 5xx, conexão recusada, corpo ilegível). Só `unknown`
com status `AGUARDANDO_RESPOSTA` vira `FALHOU`; `unreachable` **não mexe no
status** e grava evento `charge.provider_unreachable` como prova da tentativa. `pending` também grava evento
(`charge.provider_pending`) para a tela de suporte enxergar a consulta.

As transições passam a usar **CAS** no `UPDATE` (`updateMany` com guard
`status IN (origens permitidas)`): o status é comparado na própria escrita,
fechando a corrida entre ler e escrever (dois avisos simultâneos não aplicam
duas vezes; o INSERT do `event_id` e a transição correm na mesma transação
interativa).

**Por quê:** review da Fase 4 — provedor fora do ar no `check` marcava
`FALHOU` **irreversível** (estado final, callback não recupera), exatamente o
cenário que a E2Q2 manda tratar como "não sei"; e o guard lido fora da
transação permitia estado final com `paidAt` em cobrança `RECUSADO`.

---

## 37. `attempt` é injetado no envio, não gravado no payload

O corpo gravado em `WebhookDelivery.payload` **não** contém `attempt` — ele
muda a cada tentativa. O dispatcher monta `{...payload, attempt: N}` na hora do
envio e assina **esse** corpo exato. Assinar o gravado faria o produtor
recomputar sobre bytes diferentes e recusar toda tentativa > 1.

**Por quê:** Etapa 3 Q1 pede `attempt` no corpo; a assinatura tem que cobrir o
que foi enviado, byte a byte.

## 38. Evento de webhook nasce na MESMA transição da cobrança

`enqueueChargeWebhook` roda dentro da transação de `applyChargeTransition` (e a
criação `PAGO`/`RECUSADO` enfileira no mesmo `$transaction` do INSERT). Status e
delivery nunca nascem separados — não existe cobrança `PAGO` sem aviso na fila,
nem aviso órfão de estado que não aconteceu.

**Por quê:** atomicidade estado+evento; o envio em si é depois, pelo
dispatcher (persistência primeiro, motor depois).

## 39. Classificação de resposta e ciclo de 3 tentativas (T0, +30 s, +150 s)

| Resposta | Classificação | Efeito |
|---|---|---|
| 2xx | `success` | `ENTREGUE` |
| 3xx | **permanente** | `FALHOU` na 1ª — redirect **não é seguido** (mudaria de host; Caso C) |
| 4xx | permanente | `FALHOU` na 1ª (URL/credencial errados: repetir não resolve) |
| 5xx | retryable | tentativa 2 após 30 s, 3 após +150 s, depois `FALHOU` |
| timeout / conexão | retryable | idem — `AbortError`/`TimeoutError` viram `timeout`, resto `connection_error` |

Cada tentativa grava `WebhookAttempt` (status, erro, duração) + evento na linha
do tempo; ao desistir, evento `webhook.failed`. `POST /webhooks/:id/resend`
(fila morta, com ownership) volta a `PENDENTE` **reiniciando o ciclo** com
`attemptNumber` crescente — histórico preservado. Env `WEBHOOK_RETRY_DELAYS_MS`
(`"30000,150000"`) encurta o ciclo nos testes.

**Por quê:** Etapa 3 Q2 — "só `2xx` conta", "sem retry infinito", log de cada
tentativa e reenvio sob demanda na tela de suporte.

## 40. Receptor verifica HMAC por conta própria (assinatura independente)

`webhook-receiver/src/verify.ts` reimplementa HMAC-SHA256 + janela de 5 min +
`timingSafeEqual` em vez de importar o código do gateway — é o que um produtor
real faria na integração, e evita import cruzado entre workspaces. Aceita
qualquer um dos segredos configurados (`WEBHOOK_SECRETS`, default: os 3 do
seed).

## 41. Seed aponta os produtores para o receptor local

`webhookUrl` dos 3 produtores → `http://localhost:4002/webhook` (o `upsert`
atualiza bancos já populados). URLs `*.example` não resolvem e a 1ª tentativa
dava `fetch failed` no smoke — o simulador tem que **entregar de verdade**.

## 42. Receptor: modos de falha respondem sem gravar; `slow` grava e atrasa

Ordem no handler: valida timestamp → valida assinatura → parse → **modos de
falha** (`offline` derruba o socket, `redirect` 301, `error500` 500 — nenhum
persiste: o produtor caiu antes de processar, o retry reprocessa) → **persiste
com dedup** → ack. No modo `slow` o evento é gravado na hora e a resposta é
segurada (`WEBHOOK_SLOW_MS`, default 11 s > timeout de 10 s do gateway): o
gateway aborta, retenta e recebe `200 {duplicate}` — dedup na prática. Modos
via `POST /control`; painel em `/` lista eventos recebidos.

## 43. Rotas novas da Fase 5

- `GET /charges/:id/webhooks` — deliveries + `attemptLogs` da cobrança
  (ownership, 404 para outro produtor): a tela de suporte lê daqui.
- `POST /webhooks/:id/resend` — reenvio de fila morta (404 sem slug/estranho,
  409 se não estiver `FALHOU`).

## 44. Env vars da Fase 5 (todas opcionais)

`WEBHOOK_RETRY_DELAYS_MS` (esperas do ciclo), `WEBHOOK_TIMEOUT_MS` (10000),
`WEBHOOK_POLL_MS` (tick de 1 s), `WEBHOOK_SECRETS` e `WEBHOOK_SLOW_MS` no
receptor. Documentadas em `.env.example` dos dois pacotes.

## 45. Correções do review da Fase 5 (BLOCK → 3 MEDIUM + 4 LOW)

- **Claim atômico no envio:** `sendDelivery` incrementa `attempts` +
  `cycleAttempts` via `updateMany` guardado (`status PENDENTE` + valores
  lidos); quem não ganha o claim não envia. Sem isso, poll de 1 s × timeout de
  10 s deixava dois ticks lerem a mesma delivery → envio duplicado e
  `Unique constraint (deliveryId, attemptNumber)` estourando no log.
  `processDue` ainda tem flag de reentrância para o tick não sobrepor.
- **Ciclo reiniciável:** coluna nova `cycleAttempts` (migração
  `20261204210000`, tabela recriada com a ordem correta — SQLite não reposiciona
  coluna). `attempts` é o contador global (histórico/log); `cycleAttempts` é o
  ciclo do `nextState` e o `attempt` do corpo — **zera no resend**, então a
  sequência pós-reenvio é T0, +30 s, +150 s de verdade (antes, o módulo do
  contador global fazia a morte na 1ª virar T0, +150 s e a morte na 2ª virar
  desiste-direto).
- **XSS no painel do receptor:** `esc()` nos campos do evento antes do
  `innerHTML` (mesma classe do painel do provedor corrigido na Fase 4).
- Promessa do modo `slow` virou `await` (sem `.then` flutuante); `eventId` da
  timeline `webhook.failed` agora é o `eventId` do evento (não o id da
  delivery); `verifyAgainstAnySecret` morto removido; `cycleAttempts` exposto
  nas views `GET /charges/:id/webhooks` e `POST /webhooks/:id/resend`.
- **Re-review (APPROVE) fechou 2 LOWs:** `verifyWebhookSignature`/
  `isValidTimestamp` (usados só pelo teste) também saíram do gateway — ele
  só **emite** assinatura; a verificação é do produtor e mora no
  `webhook-receiver/src/verify.ts` com implementação independente (decisão 40),
  e o roundtrip forte (assinador ↔ verificador de código diferente) é o teste
  do receptor. O teste do gateway passou a provar o formato: HMAC-SHA256 hex
  recalculável com `createHmac`.

---

## Fase 6 — tela de suporte, casos e LEIAME

### 46. Roteamento mínimo por pathname, sem dependência nova

O `frontend` tem 3 telas e o desafio pede simplicidade; em vez de instalar
`react-router`, o `App.tsx` lê `window.location.pathname` e renderiza a rota
(`/suporte` → `SupportScreen`, o resto → home). Navegação por link com
reload completo — sem estado compartilhado entre telas. Trocar para
`react-router` só fizesse sentido se as telas precisassem de navegação
programática (ex.: botão "voltar" próprio), o que não é o caso.

### 47. `GET /charges/:id/timeline` como endpoint próprio

A tela de suporte (a mais importante da vaga) precisa da linha do tempo
completa num fetch só: eventos de estado, tentativas de webhook e evidências,
em ordem cronológica (`orderBy createdAt asc`). O `TimelineEvent.data` é JSON
serializado no banco (restrição do SQLite — decisão 22); o endpoint devolve
`data` **parseado** para a tela não re-serializar. Ownership igual às outras
rotas de leitura: produtor só vê a própria cobrança (`X-Producer-Slug` → 404
se não bater). A tela busca cobrança + timeline + webhooks **em paralelo**
(`Promise.all`) — mesmo produtor, mesmo header, uma latência só.

### 48. Casos reproduzidos com evidência real e IDs do ambiente local

Os casos A e C trazem os IDs efetivos da execução (cobrança, entrega,
tentativa com status HTTP e duração) — não é transcrição do enunciado, é
saída do simulador. **Caso A:** cobrança PIX fica `PENDENTE`, `webhooks` vazio
e `check` grava `charge.provider_pending` (nenhum `payment.approved` nasce sem
transição de estado). **Caso C:** receptor no modo `redirect` → 301 → entrega
`FALHOU` na 1ª tentativa (3xx é permanente, decisão 37; o enunciado usa 3
tentativas, a conclusão é a mesma). **Caso B:** fluxo análogo documentado com
timeout do provedor (sem rota de saque no backend — Etapa 5 pendente);
**Caso D:** só escrita, como manda o enunciado.

### 49. LEIAME declara o uso de IA por tabela

A regra do desafio é declarar onde a IA entrou e conseguir explicar na call.
O `LEIAME.md` lista em tabela o que a IA redigiu (código, testes, docs,
revisão) e, separado, o que **não** foi delegado (especificação, regras de
negócio com justificativa em `DECISOES.md`, interpretação dos casos) — com
fontes consultadas (Stripe webhooks/idempotency, Prisma, Express, MDN).

### 50. Correções do review da Fase 6

O `/review` deu BLOCK (2 MEDIUM + 8 LOW) e o re-review, **APPROVE** depois
das correções. As que mudaram comportamento:

- **Tolerância a falha parcial na timeline:** `parseEventData` (decisão 47)
  passou a try/catch **por evento** — uma linha com `data` corrompida vira
  `null` em vez de 500 no endpoint inteiro (o `data` é `String?` livre no
  modelo; só a escrita é nossa).
- **A tela não pode crashar:** `search()` checa 404 **e** `.ok` nos **3**
  responses (antes só `chargeRes`) — um 5xx em timeline/webhooks viraria
  `TypeError` no render e, sem error boundary, derrubava a árvore React.
- **Ordem determinística:** `orderBy` ganhou tie-break `[{createdAt},{id}]`
  — eventos no mesmo milissegundo (tentativa + falha no mesmo tick) não têm
  ordem garantida no SQLite; o teste prova a ordenação por id.
- **Acessibilidade da tela:** contraste do timestamp `text-gray-400` →
  `text-gray-500` (WCAG AA 4,5:1); reenvio com `disabled`/"Enviando…"
  (um POST por clique) e confirmação com `role="status"` (anúncio por
  leitor de tela).
- **Teste da UI:** vitest + jsdom + Testing Library no `frontend` (4 casos:
  404, 5xx sem crash, confirmação de reenvio, guarda de clique duplo) — a
  tela era a única mudança sem cobertura.

### 51. Saque nunca falha sem evidência (timeout ≠ FALHOU)

Timeout/5xx/erro de conexão no `POST /withdrawals` ao provedor **não** vira
`FALHOU`: o pedido fica `AGUARDANDO_RESPOSTA` com a reserva congelada e só
fecha pela conciliação (`POST /withdrawals/:id/check`, ESPECIFICACAO E5Q3).
Motivo: no cenário do `CASOS.md` o provedor já tinha **executado** o saque —
marcar `FALHOU` e estornar criava **dupla liquidez** (dinheiro no banco +
saldo restaurado). `unknown` (404) é a única evidência de que nada
aconteceu: aí sim `FALHOU` devolve a reserva.

### 52. Saldo é soma de lançamentos, com janela "a liberar"

`GET /balance` deriva tudo do `LedgerEntry` (nunca de campo de saldo):
`total` = `CREDIT − DEBIT`; `disponível` = crédito já liberado − débito −
reserva + estorno; `reservado` = `RESERVE − REVERSAL`. Crédito de venda
entra **"a liberar"** por `releaseDays` (2 dias úteis, configurável por
produtor): aparece no total, mas não sai do disponível antes da janela.
Saque reserva (`RESERVE`, −disponível) e, no sucesso, vira `REVERSAL` +
`DEBIT` — a reserva "vira débito" (E5Q1).

### 53. Crédito na MESMA transação da virada para PAGO

O líquido (valor − taxa 4,79 % + R$ 0,39) é creditado junto do UPDATE para
`PAGO` — tanto no caminho do callback/consulta (`applyChargeTransition`)
quanto no nascimento síncrono da cobrança (`persistNewCharge`, que grava o
status direto). O guard CAS (uma única virada) garante **um crédito por
cobrança**; sem isso, cobrança nascia PAGO e o saldo ficava zero.

### 54. Idempotência do saque espelha a das cobranças

`Idempotency-Key` obrigatória, escopada por produtor
(`{producerId}:withdrawal:{key}`), hash do payload: replay devolve o mesmo
pedido (200), payload diferente dá 409, registro sem resposta dá 409 com
`Retry-After` (pedido preso no meio). O provedor falso também deduplica
pela mesma chave — reenvio não cria transferência dupla.

### 55. Provedor falso ganha /withdrawals

`POST /withdrawals` (dedup por chave, decide conforme o modo de
comportamento), `GET /withdrawals[/:key]` e `POST /withdrawals/:key/decide`
(fechar na mão, é o que o operador faz no Caso B). No modo `timeout` o
registro **segue `processing`** e a resposta some: assim o `check` do
gateway encontra "sem desfecho" e a espera é real — se o provedor já
tivesse concluído, o Caso B fecharia sozinho e não demonstraria nada.

### 56. Testes da Fase 7 (153 no total)

`backend/test/withdrawals.test.ts` (25 casos: ledger, grafo, saldo com
janela, reserva/débito/estorno, idempotência, Caso B, conciliação,
ownership) + `provider/test/withdrawals.test.ts` (11 casos) + fake provider
com saques. O crédito no nascimento síncrono também ganhou teste — foi o
bug que o smoke real pegou (saldo zero com cobrança PAGO).

---

## Registro de mudanças

| Data | Fase | Mudança |
|---|---|---|
| 2026-12-02 | Fase 0 | Documento criado com as decisões 1–17 |
| 2026-12-02 | Fase 0 | Adicionadas decisões 18–19 após review (formatação P4F, testes de health) |
| 2026-12-02 | Fase 0 | Renomeado `readme.md` → `ENUNCIADO.md`; decisão 20 registra o porquê; referências no doc apontam para `ENUNCIADO.md` |
| 2026-12-02 | Fase 1 | Documento criado antes do código (15 respostas) |
| 2026-12-02 | Fase 1 | Review: unificado modelo de saldo (reserva só no disponível); `PENDENTE`/`EXPIRADO` → `PAGO` com confirmação tardia (fecha Caso A); webhook pós-commit; matriz de `FALHOU` completa; estados do saque enumerados; Casos A/B/C com mecanismo de reprodução declarado |
| 2026-12-03 | Fase 2 | Decisões 21–23: Prisma 7 (adapter + `prisma.config.ts`), `String` no lugar de `enum`/`Json` (restrição do SQLite), seed idempotente com os produtores dos casos |
| 2026-12-03 | Fase 2 | Fase 1 e 2 commitadas (6 commits, `7308f82`…`90f6422`); push pendente de permissão WRITE |
| 2026-12-03 | Fase 3 | Decisões 24–28: headers obrigatórios, 201/200/409 por idempotência, Pix EMV com CRC16, shape de erro único, transação atômica |
| 2026-12-03 | Fase 3 | Review BLOCK corrigido (13 achados): decisão 29 — chave de idempotência escopada por produtor+endpoint e ownership no GET; teto de amount, 413 do body-parser, aresta fora da spec removida, hash do corpo cru |
| 2026-12-03 | Fase 4 | Decisões 31–35: registro no provedor antes do INSERT (estado de nascimento), timeout → `AGUARDANDO_RESPOSTA` + `check`, callback dedupado por `event_id` na mesma transação, expiração sob demanda com `PIX_EXPIRES_MINUTES`, replay = resposta original |
| 2026-12-03 | Fase 4 | Review BLOCK corrigido (8 achados): decisão 36 — `unreachable` ≠ `unknown` no `check`, CAS nas transições, XSS no painel do provedor (formato `ch_` + escape), `PIX_EXPIRES_MINUTES` vazio, eventos de evidência, docs |
| 2026-12-03 | Fase 4 | Re-review APPROVE; 3 LOWs cosméticos corrigidos: `safeId` no painel (contexto `onclick`), `from` da timeline relido dentro da transação, comentário do grafo atualizado |
| 2026-12-03 | Fase 5 | Decisões 37–44: `attempt` injetado no envio, evento na mesma transação da transição, ciclo 3 tentativas (3xx/4xx = permanente), verificação HMAC independente no receptor, seed p/ receptor local, modos de falha sem gravação + `slow` com dedup no retry, rotas `/charges/:id/webhooks` e `/webhooks/:id/resend` |
| 2026-12-04 | Fase 5 | Review BLOCK corrigido (3 MEDIUM + 4 LOW): decisão 45 — claim atômico no envio, `cycleAttempts` (migração nova) p/ reiniciar o ciclo no resend, escape no painel do receptor, `await` no `slow`, `eventId` na timeline, código morto removido |
| 2026-12-04 | Fase 6 | Decisões 46–49: roteamento por pathname sem router, `GET /charges/:id/timeline` com ownership e `data` parseado, casos A–D com IDs reais da execução, `LEIAME.md` com tabela de uso de IA |
| 2026-12-04 | Fase 6 | Review BLOCK corrigido (2 MEDIUM + 8 LOW): decisão 50 — guard por evento no parse da timeline, `.ok` nos 3 fetch da tela, tie-break do `orderBy`, contraste AA, guarda de reenvio, testes de UI (vitest + RTL) |
| 2026-12-04 | Fase 6 | Re-review **APPROVE**; 2 LOWs de documentação corrigidos (curl nos casos A/C e esta linha no registro) |
| 2026-12-04 | Fase 7 | Decisões 51–56: saldo por lançamentos com janela de liberação, crédito do líquido na virada para PAGO (inclusive nascimento síncrono), saque com reserva/idempotência/conciliação, `AGUARDANDO_RESPOSTA` em timeout (Caso B), `/withdrawals` no provedor falso, 153 testes |

> [!note]
> Toda fase nova acrescenta suas decisões aqui — inclusive as que mudaram
> durante a implementação.
