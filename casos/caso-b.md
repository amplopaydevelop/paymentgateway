# Caso B — saque sem resposta do provedor

> Reproduzido no simulador em 04/12/2026. IDs reais da execução local:
> saque `wd_78d3608705b24456b1fb68f9738d83f4` (produtor `loja-ana`,
> R$ 30,00), idempotency key `smoke-caso-b`.

## Como reproduzir (curl)

```bash
# 1. Venda aprovada e saldo liberado (crédito da janela "a liberar").
curl -s -X POST localhost:4001/control -H 'Content-Type: application/json' -d '{"mode":"approve"}'
curl -s -X POST localhost:3000/charges -H 'Content-Type: application/json' \
  -H 'X-Producer-Slug: loja-ana' -H 'Idempotency-Key: caso-b-venda' \
  -d '{"amount":19700,"method":"card","buyerName":"Cliente Caso B","buyerEmail":"b@example.com"}'
# → espera a janela de liberação (ou envelhece o lançamento no SQLite de dev)

# 2. Provedor em modo timeout: aceita o saque e some com a resposta.
curl -s -X POST localhost:4001/control -H 'Content-Type: application/json' -d '{"mode":"timeout"}'
curl -s -X POST localhost:3000/withdrawals -H 'Content-Type: application/json' \
  -H 'X-Producer-Slug: loja-ana' -H 'Idempotency-Key: caso-b-1' \
  -d '{"amountCents":3000}'
# → status AGUARDANDO_RESPOSTA (não FALHOU: o gateway não sabe o desfecho)

# 3. O saldo mostra a reserva congelada — nem disponível, nem debitado.
curl -s localhost:3000/balance -H 'X-Producer-Slug: loja-ana'
# → "reservedCents":3000

# 4. Conciliação (E5Q3): o provedor finalmente responde.
curl -s -X POST localhost:4001/withdrawals/caso-b-1/decide \
  -H 'Content-Type: application/json' -d '{"status":"concluded"}'
curl -s -X POST localhost:3000/withdrawals/$ID/check -H 'X-Producer-Slug: loja-ana'
# → {"settled":true,"withdrawal":{"status":"CONCLUÍDO",...}}

# Reset do provedor para os próximos testes:
curl -s -X POST localhost:4001/control -H 'Content-Type: application/json' -d '{"mode":"approve"}'
```

## O que observei (fatos da execução)

- Venda **19700** creditou **18717** líquidos (taxa 4,79 % + R$ 0,39).
- Saque **5000** com provedor aprovando → `CONCLUÍDO` na hora; saldo
  18717 → **13717** (reserva vira débito, `REVERSAL` + `DEBIT` no ledger).
- Saque **3000** com provedor em `timeout` → `AGUARDANDO_RESPOSTA` e
  `reservedCents: 3000` — o valor sai do **disponível**, mas o **total**
  continua intacto (nenhum débito sem desfecho).
- Operador concluiu no provedor (`POST /withdrawals/:key/decide`) e o
  `check` do gateway conciliou: `CONCLUÍDO`, saldo final **10717**,
  reserva zerada.

## O que sei (fatos dos dados — cenário original do CASOS.md)

- 14:20:01 — saque `W-2001` criado, `valor=48000`, `status=PROCESSANDO`.
- 14:20:08 — chamada ao provedor respondeu **timeout (504) após 6,8 s**.
- 14:20:08 — o sistema marcou `W-2001` como `FALHOU` com motivo
  "erro do provedor".
- 14:20:09 — o saldo do produtor foi estornado em 48000.
- 15:40:30 — consulta ao provedor pela idempotency key `W-2001` →
  `status=CONCLUÍDO` (o provedor **executou** o saque).

## O que suponho (hipótese)

- **H1 (confirmada pelos dados):** o provedor **recebeu e concluiu** o saque,
  mas a resposta não chegou a tempo (timeout). No cenário original o gateway,
  sem saber o desfecho, tratou como falha e estornou o saldo — decisão
  correta de consistência (não debitrar duas vezes), com efeito colateral:
  o produtor tem o dinheiro **e** o saldo de volta.
- **H2:** o produtor confunde "Falhou" com "estorno" — ele vê os dois
  movimentos e acha que houve cobrança dupla.

> [!note] O simulador reproduz o fluxo, não o bug
> A implementação segue a **ESPECIFICACAO E5Q3**: timeout nunca vira
> `FALHOU` sem evidência — o pedido espera em `AGUARDANDO_RESPOSTA` e só
> fecha pela conciliação (`check`). Por isso aqui **não** há dupla
> liquidez: sem desfecho não existe estorno nem débito. O cenário acima
> (FALHOU + estorno + depois CONCLUÍDO) é o comportamento antigo que a
> spec manda eliminar — está reproduzido como **cenário a evitar**.

## O que preciso confirmar

1. O saque `W-2001` está mesmo `CONCLUÍDO` no provedor (consulta por
   idempotency key — já feita às 15:40:30).
2. O pagamento caiu na conta do produtor (extrato dele confirma — ele mesmo
   disse que o banco recebeu).
3. Houve **outra** tentativa de saque duplicada depois disso?

## O que isso significa para o produtor

- No cenário original: o dinheiro **saiu uma vez só** (o provedor executou
  `W-2001`). O estorno do saldo é **interno à plataforma** — não é um
  segundo pagamento.
- Na prática: ele recebeu o saque **e** o valor voltou para o saldo
  disponível. Ele pode gastar o saldo de novo, o que cria exposure para a
  plataforma.
- No simulador (fluxo novo): o produtor vê `AGUARDANDO_RESPOSTA` e o valor
  reservado — sem confusão de estorno; a conciliação fecha sozinha quando o
  provedor responde.

## Risco para a plataforma

- **Dupla liquidez (cenário original):** o produtor tem o dinheiro no banco
  + saldo na conta. Se sacar de novo, a plataforma paga duas vezes. É perda
  financeira direta e depende de ele "devolver" — que não é automático.
- **Mitigação implementada:** nunca estornar antes de saber o desfecho —
  `AGUARDANDO_RESPOSTA` + `check` por idempotency key (decisão 51).

## Resposta ao produtor

> Oi, Rafa! Olhei o seu saque de R$ 480,00 e a situação é esta: a
> transferência foi **executada pelo banco** (por isso o dinheiro chegou),
> mas a nossa confirmação não voltou a tempo. No fluxo novo, enquanto não
> confirmamos, o valor fica **reservado** no seu saldo (não é estornado nem
> debitado duas vezes) e a consulta ao banco fecha o pedido automaticamente.
>
> No seu caso específico ainda há o ajuste do valor que foi devolvido ao
> saldo por engano — já escalei para o time de valores com todos os dados e
> te confirmo a correção hoje.

## Ticket de escalonamento ao time técnico

```text
[Título] W-2001: timeout no provedor gerou FALHOU + estorno, mas saque CONCLUÍDO

Produtor: Rafa Cursos
Saque: W-2001 · 48000 centavos · criado 14:20:01
Linha do tempo: timeout 504 em 6,8 s (14:20:08) → FALHOU + estorno saldo
(14:20:09) → consulta idempotency key às 15:40:30 = CONCLUÍDO

Risco: dupla liquidez — saldo restaurado + saque executado no provedor.

Pedidos:
1. Débito manual do saldo do produtor (estorno indevido de 48000).
2. Conferir se não houve novo saque com o saldo restaurado.
3. Resolvido no simulador: em timeout o pedido fica AGUARDANDO_RESPOSTA
   (decisão 51) e só fecha via `check` — nunca estorna sem saber o
   desfecho do provedor.
```
