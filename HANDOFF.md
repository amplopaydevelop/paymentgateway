# HANDOFF — de onde o próximo agente segue

> [!tip] TL;DR
> Simulador de gateway AmploPay (teste técnico) em `/home/c2000/projects/paymentgateway`,
> branch `cauan-lagrotta`. **Fases 0–7 commitadas e pushadas no fork**
> (`c59a73f`…`aa0bd6e` na Fase 7). **PR #8 ABERTO** para `main`
> (<https://github.com/amplopaydevelop/paymentgateway/pull/8>).
> **Fase 7 (saldo + saque + Caso B): gates verdes (153 testes), review P4F
> não rodou (limite de uso da ferramenta)** — decisões 51–56 no `DECISOES.md`.
> **Nunca commitar/push sem permissão explícita do usuário.**

Atualizado em: 2026-12-05 (Fase 7 pushada; PR #8 aberto).

Atualizado em: 2026-12-04 (Fase 5 commitada e pushada).

---

## 1. Workflow obrigatório (instruções do usuário — INEGOCIÁVEL)

Estas regras vêm direto das instruções do usuário na sessão anterior e valem
para **todas** as fases:

1. **Antes de cada fase:** rodar `/review` (skill
   `review-before-mr` → `/home/c2000/.claude/skills/review-before-mr/SKILL.md`,
   com as regras P4F em `/home/c2000/.claude/plugins/cache/p4f-standards/p4f-nodejs-standards/1.14.0/rules/`)
   e depois `/smart-commit`
   (`/home/c2000/.config/opencode/commands/smart-commit.md`) — o smart-commit
   gera **apenas o plano** de commits.
2. **Commit e push SÓ com permissão explícita do usuário.** `/smart-commit`
   apresenta o plano; espera o "pode commitar".
3. **Padrão de commit/branch** conforme
   `fitcultural/PADROES-DE-ENTREGA.md` (prevalece sobre o que o smart-commit
   sugerir — o smart-commit sugere escopo, o padrão do repo é **sem escopo**):
   - branch: `cauan-lagrotta`
   - formato: `<tipo>: <descrição em inglês imperativo>`
   - tipos: `feat` `fix` `docs` `test` `chore` `refactor` `ci`
   - exemplo: `feat: add prisma schema, migration and seed`
4. **Toda decisão** (inclusive as do review) vai para `DECISOES.md` — uma
   seção numerada (`## N. Título`) + linha no "Registro de mudanças".
5. **Validações antes de apresentar qualquer fase:** `npm run typecheck`,
   `npm run lint`, `npx prettier --check .`, `npm test` — tudo verde, e os 4
   processos do `npm run dev` respondendo `/health`.
6. **Idioma:** respostas e comentários em pt-BR; nomes de código em inglês.
7. **Ao final de cada etapa/fase:** mandar ao usuário **um `curl` pronto para
   copiar e colar de cada chamada nova** da API (como foi feito na Fase 3) —
   o usuário testa via terminal. Incluir sempre o de criação, os de erro
   relevantes e o de consulta.
8. Escopo mínimo primeiro (ver "Fases").

---

## 2. Status das fases

| Fase | O que é | Status | Commit |
|---|---|---|---|
| **0** | Scaffold do monorepo (workspaces, Express/TS ×4, Vite/React/Tailwind, Vitest, tooling) | ✅ concluída | ✅ **7 commits** na `cauan-lagrotta` (`884fc81`…`093dcc9`) |
| **1** | `ESPECIFICACAO.md` — 15 respostas antes do código | ✅ concluída + review feito (2 HIGH corrigidos) | ✅ commitada (`7308f82`) com a Fase 2 |
| **2** | Prisma + SQLite: schema (9 modelos), migração `init`, adapter `better-sqlite3` + `prisma.config.ts`, seed idempotente, `db:init`, 8 testes de constraints | ✅ concluída; `/review` WARNING corrigido; **commits `cb6e6e4`…`b015747`** | ✅ commitada |
| **3** | Etapa 1 do enunciado — **Cobrança** (`POST /charges`, `Idempotency-Key`, estados, Pix EMV) | ✅ `/review` BLOCK (1 HIGH) corrigido → **APPROVE** no re-review; 27 testes novos, **37/37** | ✅ commitada (`e82457f`…`75d6d13`) |
| **4** | Etapa 2 — **Pagamento e provedor** (registro no provedor, callbacks/dedup, `check`, painel) | ✅ **`/review` APPROVE** — 8 achados + 3 LOWs corrigidos; 81 testes verdes; smoke HIGH e dev vivo ok | ✅ commitada (`c795e97`…`7743260`) e pushada no fork |
| **5** | Etapa 3 — **Webhook ao produtor** (HMAC, 3 tentativas, fila morta + resend, receptor `:4002`) | ✅ `/review` BLOCK → 3 MEDIUM + 4 LOW corrigidos → **re-review APPROVE** (decisão 45); 109 testes verdes; smoke real ok | ✅ commitada (`787cd0f`…`442015b`) e pushada no fork |
| **6** | **Tela de suporte** (linha do tempo: eventos, tentativas, lançamentos) | ✅ `GET /charges/:id/timeline` + `SupportScreen` + rota `/suporte`; `/review` BLOCK → 10 achados corrigidos → **re-review APPROVE** (decisão 50); 116 testes verdes | ✅ commitada (`2e894b2`…`0558188`) e pushada no fork |
| **7** | **Frontend** (fluxo no Vite :5173) | ✅ roteamento por pathname + vitest/jsdom (4 testes da tela) | ✅ junto com a Fase 6 |
| **8** | **Casos A e C** (`casos/caso-a.md`, `caso-c.md` + reprodução no simulador) | ✅ reproduzidos com IDs reais; `caso-b.md` reproduzido na Fase 7, `caso-d.md` (escrita) | ✅ junto com a Fase 6 (B na Fase 7) |
| **9** | Etapa 4 — **Saldo, taxas e conciliação** (ledger) | ✅ `GET /balance` + crédito na virada p/ PAGO + janela de liberação; decisões 52–53 | ✅ commitada (`c59a73f`…`aa0bd6e`) e pushada |
| **10** | Etapa 5 — **Saque** | ✅ `POST /withdrawals` (reserva/idempotência) + `check` (conciliação E5Q3) + `/withdrawals` no provedor; decisões 51, 54–55 | ✅ commitada e pushada |
| **11** | **Caso B** + `LEIAME.md` (desejável) | ✅ Caso B **reproduzido** (timeout → `AGUARDANDO_RESPOSTA` → conciliação) + `LEIAME.md` atualizado | ✅ junto com a Fase 7 |

> [!warning] Fases 3–11 são **reconstruídas**
> O plano detalhado original (3–11) não está em arquivo nesta sessão; a lista
> acima foi montada a partir do consolidado: *"mínimo primeiro (etapas 1–3 +
> tela de suporte + casos A e C), depois etapas 4–5 + caso B; ordem 7→8
> (frontend → casos) mantida"* + objetivo final (LEIAME.md). **Confirme com o
> usuário** antes de seguir cegamente a numeração — o conteúdo de cada fase
> (etapas do `ENUNCIADO.md`) está correto; só a numeração pode diferir do
> plano original.

**Regras de escopo (do usuário):**

- **Mínimo:** Etapas 1–3 + tela de suporte + casos **A e C** (fases 3–8).
- **Desejável:** Etapas 4–5 + caso **B** (fases 9–11).
- Ordem 7→8 (frontend antes dos casos) é intencional — manter.
- Caso D é só de escrita, sem simulador (`CASOS.md`).

---

## 3. Próximo passo (passo exato)

1. **PR #8 aberto** — <https://github.com/amplopaydevelop/paymentgateway/pull/8>
   (`cauan-lagrotta` → `main`). Acompanhar review/merge.
2. **`/review` da Fase 7** (saldo + saque — subagente P4F) quando a
   ferramenta voltar: o review **não rodou** (limite de uso atingido), só os
   gates (153 testes, typecheck/lint/prettier zerados). Corrigir o que
   bloquear e atualizar o PR.
3. **Pendências possíveis** (prazo 04/12 já passou; call 07/12): telas
   `checkout` e `painel` do frontend (hoje só a de suporte existe).
4. Ao final de cada fase: atualizar `DECISOES.md`, a tabela deste arquivo e
   **mandar os `curl` de cada chamada nova** (regra 7 do workflow).

<details>
<summary>Plano de commits da Fase 5 (COMMITADO e pushado em 04/12 — referência)</summary>

| # | Mensagem | Commits |
|---|---|---|
| 1 | `feat: add webhook signature and event schema` | `787cd0f` |
| 2 | `feat: dispatch webhook deliveries with retry and dead letter` | `787f1b3` |
| 3 | `feat: enqueue webhooks on charge transitions` | `8e41d4a` |
| 4 | `feat: wire webhook routes and dispatcher on boot` | `7993d49` |
| 5 | `feat: point producers at the local webhook receiver` | `c1ae501` |
| 6 | `test: cover webhook delivery and receiver flows` | `c4d1f16` |
| 7 | `feat: add webhook receiver with signature verification` | `536b4de` |
| 8 | `chore: document webhook environment variables` | `ec6d04d` |
| 9 | `docs: record phase 5 decisions and handoff` | `442015b` |

</details>

<details>
<summary>Plano de commits da Fase 4 (COMMITADO e pushado em 03/12 — referência)</summary>

| # | Mensagem | Commits |
|---|---|---|
| 1 | `feat: add provider client and charge transition helpers` | `c795e97` |
| 2 | `feat: register charge at provider before persisting it` | `2170171` |
| 3 | `feat: apply provider callbacks with idempotent dedup` | `aa12bc2` |
| 4 | `feat: add fake provider store and control panel` | `0abfa54` |
| 5 | `test: cover charge payment and callback flows` | `674674c` |
| 6 | `test: cover fake provider behaviors` | `365e76e` |
| 7 | `chore: document phase 4 environment variables` | `e083bf9` |
| 8 | `docs: record phase 4 decisions and handoff` | `7743260` |

</details>

<details>
<summary>Plano de commits das Fases 1+2 (JÁ COMMITADO em 03/12 — referência)</summary>

| # | Mensagem | Commits |
|---|---|---|
| 1 | `docs: add gateway simulator specification` | `7308f82` |
| 2 | `feat: add prisma schema, migration and seed` | `cb6e6e4` |
| 3 | `test: add prisma constraint tests` | `7eb3391` |
| 4 | `chore: allow node globals and console in local scripts` | `2ff16b5` |
| 5 | `docs: record phase 2 decisions and db setup` | `b015747` |
| 6 | `docs: add handoff with phase status and next steps` | `90f6422` |

</details>

---

## 4. Bloqueios conhecidos

- ~~**Push para `origin` bloqueado (READ/403)**~~ — **RESOLVIDO em 03/12:**
  seguiu o fluxo do `fitcultural` — fork `CauanLagrotta/paymentgateway` +
  remote `fork` + `git push -u fork cauan-lagrotta` (branch **enviada**, 20
  commits até `75d6d13`, trackeando `fork/cauan-lagrotta`). Push na base
  continua READ-only; tudo vai pelo fork.
- **PR `cauan-lagrotta` → `main`:** **não abrir ainda** — instrução explícita
  do usuário (03/12): só o push por enquanto; o PR segue a regra de abrir
  **ao final dos itens mínimos** (fases 3–8). Comando quando chegar a hora:
  `gh pr create -R amplopaydevelop/paymentgateway -B main -H CauanLagrotta:cauan-lagrotta`.
- **Entrega:** até **04/12 17:05**; call de review **07/12**.

---

## 5. Estado do repo (2026-12-05)

- Branch `cauan-lagrotta` com **61 commits** — até `0558188` (fim da Fase 6)
  + 8 da Fase 7 (`c59a73f`…`aa0bd6e`), tudo **pushado no fork**
  (`0558188..aa0bd6e`).
- **PR #8 ABERTO** para `main`:
  <https://github.com/amplopaydevelop/paymentgateway/pull/8>
  (criado com `gh pr create -R amplopaydevelop/paymentgateway -B main -H
  CauanLagrotta:cauan-lagrotta`, ordem do usuário em 05/12).
- **Remotes:** `origin` = `amplopaydevelop/paymentgateway` (base, READ);
  `fork` = `CauanLagrotta/paymentgateway` (dono, escrita). A branch
  `cauan-lagrotta` trackea `fork/cauan-lagrotta` — commits novos:
  `git push fork cauan-lagrotta`.
- Working tree: **só o `HANDOFF.md` sujo** (este status — entra no próximo
  commit de docs). Todo o resto da Fase 7 está commitado.
- `backend/.env` e `backend/dev.db` existem localmente e estão **gitignored**
  (ok — `DATABASE_URL` só aponta caminho de arquivo, não é segredo; versão
  versionada é `.env.example`).
- Banco: SQLite `backend/dev.db`, migrações `prisma/migrations/*_init/`
  (Fase 2) + `*add_webhook_cycle_attempts/` (Fase 5) — já aplicadas no dev
  (`migrate deploy`); migrações rodam são imutáveis.
- Seed: 3 produtores fictícios (Loja Ana, Rafa Cursos, Duda Infoprodutos) já
  populados — protagonistas do `CASOS.md`.
- Processos dev: `nohup npm run dev > /tmp/opencode/dev-fase0.log 2>&1 &`
  (4 processos: gateway `:3000`, provedor `:4001`, receptor `:4002`, Vite
  `:5173` com proxy `/api` → 3000). Parar: `kill <pid>` do log.
  `tsx watch` reinicia sozinho ao salvar arquivo.
- Env do provedor: `GATEWAY_CALLBACK_URL` (default
  `http://localhost:3000/provider-callbacks`); do gateway: `PROVIDER_URL`
  (default `http://localhost:4001`), `PROVIDER_TIMEOUT_MS` (2000),
  `PIX_EXPIRES_MINUTES` (30; `0` = nasce vencida — reproduz o Caso A).

---

## 6. Comandos úteis

```bash
cd /home/c2000/projects/paymentgateway

# setup do banco (cria .env se faltar, generate + migrate + seed idempotente)
npm run db:init -w backend

# validações de sempre (rodar antes de apresentar qualquer fase)
npm run typecheck && npm run lint && npx prettier --check . && npm test

# 4 processos
nohup npm run dev > /tmp/opencode/dev-fase0.log 2>&1 &
curl -s localhost:3000/health   # gateway
curl -s localhost:4001/health   # provedor fake
curl -s localhost:4002/health   # receptor webhook
curl -s -o /dev/null -w "%{http_code}" localhost:5173/   # frontend
```

---

## 7. Arquivos-guia

| Arquivo | Papel |
|---|---|
| `HANDOFF.md` (este) | estado do trabalho + workflow + próximo passo |
| `ENUNCIADO.md` | enunciado original do teste (5 etapas + 15 perguntas) |
| `ESPECIFICACAO.md` | Fase 1 — contrato das 15 respostas (commitada) |
| `DECISOES.md` | decisões 1–56 + registro por fase (atualizar sempre) |
| `CASOS.md` | casos A–D a reproduzir |
| `README.md` | como subir (3 comandos) |

---

## Registro de mudanças

| Data | Mudança |
|---|---|
| 2026-12-03 | HANDOFF.md criado com workflow, status das fases 0–2, plano de commits e próximo passo |
| 2026-12-03 | Fases 1–2 commitadas (6 commits); Fase 3 implementada, revisada e commitada (4 commits `e82457f`…`75d6d13`); regra 7 dos `curl` por etapa adicionada ao workflow |
| 2026-12-03 | Fase 4 implementada (Etapa 2): registro no provedor, callbacks com dedup, `check`, expiração, painel do provedor — validações verdes, `/review` em andamento |
| 2026-12-03 | Fork `CauanLagrotta/paymentgateway` criado; remote `fork` adicionado; branch `cauan-lagrotta` pushada (20 commits, `75d6d13`) — **PR ainda não aberto** (ordem do usuário) |
| 2026-12-03 | Review Fase 4: **BLOCK** (1 HIGH + 3 MEDIUM + 4 LOW) → todos corrigidos (DECISOES 36: `unreachable` ≠ `unknown`, CAS nas transições, XSS do painel, `PIX_EXPIRES_MINUTES` vazio, eventos de evidência); 62+16 testes verdes; re-review em andamento |
| 2026-12-03 | Re-review Fase 4: **APPROVE** (8 achados confirmados resolvidos, 81 testes); 3 LOWs finais corrigidos (escape de handler do painel com `safeId`, `from` da timeline relido na transação, comentário obsoleto do grafo) — gates re-verdes |
| 2026-12-03 | Fase 4 **commitada** (8 commits `c795e97`…`7743260`) e **pushada no fork**; PR continua não aberto; próximo: Fase 5 (Etapa 3 — webhook) |
| 2026-12-03 | Fase 5 **implementada** (Etapa 3 — webhook HMAC, dispatcher 3 tentativas, fila morta + resend, receptor `:4002`); 107 testes verdes; smoke real de entrega/401/dedup; aguardando `/review` |
| 2026-12-04 | Review Fase 5: **BLOCK** (3 MEDIUM + 4 LOW) → todos corrigidos (DECISOES 45: claim atômico, `cycleAttempts` com migração nova, escape no painel, `await` no `slow`, `eventId` na timeline, código morto removido); 110 testes verdes |
| 2026-12-04 | Re-review Fase 5: **APPROVE**; 2 LOWs fechados — `verifyWebhookSignature`/`isValidTimestamp` (só-teste) removidos do gateway (verificação mora no receptor, decisão 40) e HANDOFF corrigido (migração nova listada, contagens 110/19, DECISOES 37–45) |
| 2026-12-04 | Fase 5 **commitada** (9 commits `787cd0f`…`442015b`) e **pushada no fork**; PR continua não aberto; próximo: Fase 6 (tela de suporte) |
| 2026-12-04 | Fase 6 **implementada** (timeline + tela de suporte + casos A/C + LEIAME); `/review` **BLOCK** (2 MEDIUM + 8 LOW) → 10 corrigidos (DECISOES 50: guard no parse, `.ok` nos 3 fetch, tie-break, contraste, guarda de reenvio, 4 testes de frontend) → **re-review APPROVE** |
| 2026-12-04 | Fase 6 **commitada** (9 commits `05e174c`…`0558188`) e **pushada no fork** (`2dc570d..0558188`); 116 testes verdes |
| 2026-12-04 | Fase 7 **implementada** (Etapa 4–5: saldo por lançamentos com janela, saque com reserva/idempotência/conciliação, `/withdrawals` no provedor, Caso B reproduzido); DECISOES 51–56; **153 testes verdes** + smoke real completo — aguardando `/review` |
| 2026-12-05 | Fase 7 **commitada** (8 commits `c59a73f`…`aa0bd6e`) e **pushada**; review P4F não rodou (limite de uso da ferramenta); **PR #8 aberto** para `main` (ordem do usuário) |
