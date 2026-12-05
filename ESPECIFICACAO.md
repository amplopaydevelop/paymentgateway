---
title: Especificação do simulador de gateway AmploPay
date: 2026-12-02
status: active
tags: [especificacao, teste-tecnico, amplopaysim, pagamentos]
---

# ESPECIFICACAO.md — respostas às 15 perguntas

> [!tip] TL;DR
> Este é o desenho escrito **antes do código** (exigência do `ENUNCIADO.md`):
> 5 etapas × 3 perguntas = 15 respostas. Cada resposta vira decisão de
> implementação; divergências entre desenho e código são registradas no final.

## Público

Para quem revisar a solução (técnico e call): este doc explica **o que o
simulador faz e por quê**, em ordem — da cobrança ao saque. Se uma resposta
mudar durante a implementação, ela é atualizada aqui e assinalada.

---

## Etapa 1 — Cobrança

### 1. Quais informações mínimas uma cobrança precisa ter, e por que guardar o valor como inteiro em centavos?

`id`, `amount` em centavos, `method` (`pix` | `card`), `status`, comprador
fictício (nome + e-mail), `created_at`, `idempotency_key` e, quando houver,
o id no provedor e o código Pix a pagar. **Centavos porque float em binário
não é exato** (0,1 + 0,2 ≠ 0,3): inteiro é somável e comparável, igual ao
que banco e adquirente usam. R$ 19,70 é `1970`; arredondar é só na exibição.

### 2. Quais estados a cobrança pode ter? Quais transições são permitidas e quais nunca podem acontecer?

Estados: `PENDENTE`, `AGUARDANDO_RESPOSTA` (provedor não respondeu),
`PAGO`, `RECUSADO`, `FALHOU` (erro definitivo do próprio gateway — nasce de
`PENDENTE` ou `AGUARDANDO_RESPOSTA`) e `EXPIRADO`. Permitidas: `PENDENTE` →
todos os demais (inclusive `PAGO` — é o caminho do **Caso A**, confirmação
que chega tarde); `AGUARDANDO_RESPOSTA` → `PAGO`/`RECUSADO`/`FALHOU` via
consulta. **Nunca**: `PAGO`/`RECUSADO` voltarem a `PENDENTE`, ou `RECUSADO`
virar `PAGO` sem novo pagamento. `EXPIRADO` → `PAGO` só com confirmação
tardia do provedor (Pix pode cair depois do prazo).

### 3. O que acontece se o produtor enviar o mesmo pedido de cobrança duas vezes (clicou 2x, ou deu timeout e tentou de novo)?

O `Idempotency-Key` é gravado com hash do payload e resposta original:
mesma chave + mesmo payload → **mesma cobrança** de volta (HTTP 200, mesmo
`id`), sem criar outra. Chave repetida com payload diferente → `409` (erro
do cliente, não silêncio); chave repetida enquanto o primeiro pedido ainda
processa → `409` com retry-after. Clique duplo e retry pós-timeout nunca
geram cobrança duplicada.

---

## Etapa 2 — Pagamento e provedor

### 1. Qual é a diferença entre Pix e cartão no seu fluxo (quem avisa quem, e quando)?

**Cartão é síncrono**: o gateway chama o provedor na hora e
aprovado/recusado vem na mesma chamada, em segundos — gateway atualiza e
avisa o produtor. **Pix é assíncrono**: o gateway só emite o código; o banco
confirma depois, o provedor **avisa o gateway** (callback) ou é **consultado
por ele** (periódico enquanto `PENDENTE`, ou sob demanda na tela de
suporte). Em ambos, quem fala com o produtor é sempre o gateway, com
webhook assinado.

### 2. Se o provedor não responder dentro do seu limite de tempo, qual é o estado da cobrança e por que não marcá-la como "falhou"?

`AGUARDANDO_RESPOSTA` — **não** `FALHOU`. Timeout é "não sei", não "deu
errado": o provedor pode ter efetivado a transação antes da conexão cair.
Marcar `FALHOU` mentiria ao produtor e convidaria a reprocessar em cima de
pagamento já feito (mecanismo análogo ao **Caso B**). O gateway consulta o
provedor pela chave de idempotência até o desfecho fechar.

### 3. Como você evita processar duas vezes o mesmo aviso do provedor?

Cada aviso tem `event_id` único, gravado com `UNIQUE`. Os efeitos do aviso
(atualizar status, creditar saldo, gerar o evento de webhook) correm numa
**transação de banco** que inclui esse INSERT; o **POST HTTP ao produtor
dispara após o commit** (nunca dentro da transação). Aviso repetido → o
INSERT conflita → `200` sem efeito. A transição de status ainda é "guard":
segundo `payment.approved` de cobrança já `PAGO` é no-op.

---

## Etapa 3 — Aviso ao produtor (webhook)

### 1. Quais informações vão no evento, e como o produtor sabe que ele veio do gateway e não de um impostor?

Corpo com `event_id` (ex.: `EV-3001`), `type` (`payment.approved`…),
`created_at`, `attempt` e a cobrança (`id`, `amount` em centavos, `method`,
comprador mascarado). Autenticação: **HMAC-SHA256 do corpo bruto** com
segredo compartilhado em `X-Signature` + `X-Timestamp`; o produtor recomputa
e compara em **tempo constante**, janela de 5 min contra replay — não bate →
`401`, sem efeito. Segredo conhece só gateway e produtor.

### 2. Quantas vezes tentar de novo, com que intervalo, e o que fazer quando as tentativas acabam?

**3 tentativas** com espera crescente: T0, +30 s, +150 s no simulador
(em produção, minutos, com jitter). Só `2xx` conta como entregue. Ao
esgotar: webhook `FALHOU` com **log de cada tentativa** (status, erro,
duração) e a tela de suporte tem **"reenviar"**, que dispara nova tentativa
sob demanda reiniciando a sequência. Sem retry infinito: loop eterno esconde
o problema.

### 3. Como o produtor evita processar o mesmo evento duas vezes? E o que muda se ele responder 301, 500 ou muito devagar?

Produtor grava `event_id` com `UNIQUE` antes do efeito; conflito → `200`
já-processado, sem repetir — entrega é at-least-once, efetivo é
exactly-once. **301**: não seguimos o redirect (mudaria de host, assinatura
não vale) — conta como falha; três `301` = URL antiga (**Caso C**).
**500** = erro dele, retry resolve. **Lento** > 10 s = timeout, conta como
falha. `4xx` permanente (401/404) para na primeira: repetir não conserta.

---

## Etapa 4 — Saldo, taxas e conciliação

### 1. Por que guardar lançamentos em vez de só atualizar um número de saldo?

**Saldo é uma soma, não um campo.** Com lançamentos (crédito, débito,
reserva, estorno — nunca apagados) dá para explicar cada centavo ao produtor,
reconstruir o saldo a qualquer momento, corrigir erro com lançamento de
ajuste (histórico preservado) e conciliar linha a linha com o provedor.
`UPDATE` num número só responde "quanto", nunca "quem, quando e por quê".

### 2. Dê um exemplo numérico de taxa e valor líquido de uma venda, e diga quando esse dinheiro fica disponível.

Venda **19700** (R$ 197,00), taxa **4,79 % + R$ 0,39**:
`19700 × 0,0479 = 943,63` → **944** de percentual + **39** fixos = **983**;
líquido `19700 − 983 =` **18717** (R$ 187,17). O crédito entra como **"a
liberar"** por **2 dias úteis** (janela anti-fraude, configurável): aparece
no saldo total, mas só vira **disponível** para saque quando a janela fecha.

### 3. Como descobrir que gateway e provedor discordam (por exemplo, "pago no provedor, pendente aqui")?

**Anti-join nos dois sentidos**, período a período: `PAGO` no gateway ×
settled no provedor, casando por identificador. No provedor e não `PAGO` aqui
= callback perdido (Caso A silencioso — cobrança `PENDENTE` sem aviso
processado); inverso = crédito indevido; valor divergente = taxa/ajuste mal
aplicado. Cada item vira ocorrência com os IDs; a linha do tempo explica.

---

## Etapa 5 — Saque

### 1. O que acontece com o saldo do produtor desde o pedido até a conclusão, em cada desfecho (sucesso, recusa, desconhecido)?

Estados: `PROCESSANDO` → `CONCLUÍDO` | `RECUSADO`, ou
`AGUARDANDO_RESPOSTA` (timeout), ou `FALHOU` (erro definitivo do gateway —
ex.: saldo insuficiente, nem chega ao provedor). No pedido cria-se uma
**reserva**: o valor sai do **disponível**; o **total não muda**. Sucesso →
reserva vira débito (total e disponíveis caem). Recusa → estorno da reserva
(disponível volta). Desconhecido → **reserva permanece presa**; nada mais é
lançado até o desfecho.

### 2. Quando o provedor não responde, qual é o estado do saque e por que não devolver o saldo na hora?

`AGUARDANDO_RESPOSTA` — não é `FALHOU`. **Não devolvemos** porque o provedor
pode já ter movido o dinheiro: devolver agora e descobrir depois que pagou é
**pagar duas vez** — perda real, pior que saldo preso (é o **Caso B**). A
reserva fica até a consulta à chave de idempotência fechar o desfecho.

### 3. Como evitar pagar duas vezes o mesmo saque, e como o suporte descobre o desfecho real?

**Idempotência em duas pontas**: `POST /withdrawals` exige `Idempotency-Key`
(mesma chave → mesmo saque) e a mesma chave vai ao provedor, que também
deduplica. O suporte vê o desfecho na **linha do tempo**: status, resultado
da última consulta ao provedor e lançamentos de reserva/estorno. Enquanto
`AGUARDANDO_RESPOSTA`, o sistema consulta sozinho (backoff) e, se não
convergir, escala com o histórico completo.

---

## Reprodução dos casos

| Caso | Como o desenho o reproduz |
|---|---|
| **A** (Pix pago, não creditado) | Seed: cobrança `PENDENTE` + confirmação no provedor + webhook previsto **sem envio**. O suporte usa **"consultar provedor"** na tela → `PENDENTE` → `PAGO`, gera o evento e o **"reenviar"** entrega o aviso. |
| **B** (saque "Falhou", estornado) | O fluxo padrão **evita** o bug (`AGUARDANDO_RESPOSTA`). O caso é reproduzido com a **flag `LEGACY_TIMEOUT_AS_FAILURE`** no gateway: timeout vira `FALHOU` + estorno, e a consulta posterior mostra `CONCLUÍDO` — a linha do tempo mostra exatamente o erro histórico que a flag demonstra. |
| **C** (webhook 301) | Receptor configurado em modo **301**: 3 tentativas, log de cada uma, desistência — e o botão **"reenviar"** após a produtora corrigir a URL. |

---

## Registro de mudanças

| Data | Fase | Mudança |
|---|---|---|
| 2026-12-02 | Fase 1 | Documento criado antes do código (15 respostas) |
| 2026-12-02 | Fase 1 | Review: unificado modelo de saldo (reserva só no disponível); `PENDENTE`/`EXPIRADO` → `PAGO` com confirmação tardia (fecha Caso A); webhook pós-commit; matriz de `FALHOU` completa; estados do saque enumerados; Casos A/B/C com mecanismo de reprodução declarado |

> [!note]
> Se uma resposta mudar durante a implementação, a linha nova entra aqui com
> data e motivo — sem apagar o que foi decidido antes.