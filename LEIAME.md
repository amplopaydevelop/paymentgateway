# LEIAME — fontes e uso de IA

> **TL;DR:** este projeto foi construído com apoio de **IA** (agente de
> código), usado para escrever código, testes e documentação. As decisões de
> arquitetura e de lógica de negócio estão registradas em `DECISOES.md` e
> você pode perguntar qualquer uma delas na call — esta página lista
> exatamente onde a IA entrou e o que eu consultei por fora.

## O que é este repositório

Simulador local e **fictício** de um gateway de pagamentos (teste técnico
AmploPay). Sobe com 3 comandos (ver `README.md`), roda tudo na sua máquina e
não usa nenhum dado real, chave ou provedor de verdade.

| Parte | Onde está |
|---|---|
| Backend (gateway) | `backend/` — Express + Prisma/SQLite, porta `:3000` |
| Provedor falso | `provider/` — simula banco/adquirente, porta `:4001` |
| Receptor de webhook | `webhook-receiver/` — valida assinatura e simula falhas, porta `:4002` |
| Frontend | `frontend/` — React + Vite + Tailwind, porta `:5173` |
| Especificação | `ESPECIFICACAO.md` — 15 perguntas respondidas **antes** de programar |
| Casos | `casos/caso-a.md` … `caso-d.md` — A, B e C reproduzidos no simulador com IDs reais, D só escrita |
| Decisões | `DECISOES.md` — 56 decisões com o porquê de cada uma |

## Onde usei IA

**Ferramenta:** agente de código (Claude Code / OpenCode) dentro do meu
ambiente de desenvolvimento, ao longo de toda a construção.

| Uso | Detalhe |
|---|---|
| Código do simulador | Backend, provedor, receptor e frontend foram **redigidos com a IA** a partir da minha `ESPECIFICACAO.md`; eu revisei, ajustei e testei cada entrega |
| Testes automatizados | Estrutura e asserções propostas pela IA; os 153 testes passam e eu validei o que cada um cobre |
| Documentação | `DECISOES.md`, `HANDOFF.md`, `casos/*` e este arquivo redigidos com apoio da IA |
| Revisão de código | Subagente revisor independente (prompt de revisão padrão do time) rodou **bloqueando** entregas com problemas — a Fase 5 (webhook) só foi para o ar depois de corrigir 3 achados médios e 4 baixos apontados por ele |
| Correção de bugs | Ex.: falha de concorrência no envio de webhook (claim atômico) e ordenação de colunas em migração SQLite — detectados na revisão e corrigidos por mim com a IA |

**O que NÃO foi delegado à IA:**

- As respostas das 15 perguntas da `ESPECIFICACAO.md` (escritas antes de
  qualquer código — é a minha especificação).
- As decisões de regra de negócio (o "porquê" de cada uma está em
  `DECISOES.md`: transições de estado, idempotency key, classificação de
  resposta de webhook, ciclo de retry, etc.).
- A reprodução e interpretação dos casos A–D (`casos/`).

> [!warning] Para a call
> Consigo explicar **qualquer parte** deste projeto: pergunte pelo caminho
> do dinheiro (criação → provedor → webhook → saldo → saque), pelas
> transições de estado ou pela classificação de falha de webhook. Cada
> decisão com justificativa está escrita em `DECISOES.md`.

## Fontes consultadas

| Fonte | Para que |
|---|---|
| [`ESPECIFICACAO.md`](ESPECIFICACAO.md) / [`ENUNCIADO.md`](ENUNCIADO.md) deste repositório | Requisitos, etapas e regras do desafio |
| Documentação do [Stripe — webhooks](https://stripe.com/docs/webhooks) | Conceito de assinatura HMAC no evento (`Stripe-Signature`), reentrega at-least-once e verificação de timestamp |
| Documentação do [Stripe — idempotency](https://stripe.com/docs/api/idempotency) | Padrão de `Idempotency-Key` para reenvio seguro da criação de cobrança |
| Docs do [Prisma](https://www.prisma.io/docs) e do [SQLite](https://www.sqlite.org/lang.html) | Migrações, transações e comportamento de colunas (SQLite não reposiciona coluna — ver `DECISOES.md` #45) |
| Docs do [Express](https://expressjs.com/pt-br/) e da [MDN — Fetch](https://developer.mozilla.org/pt-BR/docs/Web/API/Fetch) | Rotas, middleware e `redirect: "manual"` para não seguir 3xx |
| Docs do [Vite](https://vite.dev/) / [React](https://react.dev/) / [Tailwind](https://tailwindcss.com/) | Frontend, proxy de `/api` para o gateway |
| Normas internas do time (`~/.claude/CLAUDE.md`, `fitcultural/PADROES-DE-ENTREGA.md`) | Padrão de commits, testes obrigatórios e organização do repositório |

## Como rodar e testar

```bash
npm install
npm run db:init -w backend
npm run dev
```

- Frontend: <http://localhost:5173> (checkout, painel e **tela de suporte**)
- Testes: `npm test` (153 verdes: 109 backend + 27 provedor + 13 receptor + 4 frontend)
- Casos: siga `casos/caso-a.md`, `caso-b.md` e `caso-c.md` — cada um traz
  os `curl` exatos usados na reprodução
