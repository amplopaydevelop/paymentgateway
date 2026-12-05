# Caso A — Pix pago e não creditado

> Reproduzido no simulador em 04/12/2026. IDs reais da execução local:
> cobrança `ch_7c7a4ab07d214f1096a22152e3b837b3` (produtor `loja-ana`, PIX
> R$ 197,00).

## Como reproduzir (curl)

```bash
# 1. Cria a cobrança PIX — nasce PENDENTE e nada muda sem transição.
curl -s -X POST localhost:3000/charges \
  -H 'Content-Type: application/json' \
  -H 'X-Producer-Slug: loja-ana' \
  -H 'Idempotency-Key: caso-a-1' \
  -d '{"amount":19700,"method":"pix","buyerName":"Cliente Teste","buyerEmail":"cliente@teste.com"}'
# → copie o "id" da resposta para $ID

# 2. Linha do tempo e webhooks (o segundo vem vazio — nenhum envio registrado).
curl -s "localhost:3000/charges/$ID/timeline" -H 'X-Producer-Slug: loja-ana'
curl -s "localhost:3000/charges/$ID/webhooks"  -H 'X-Producer-Slug: loja-ana'

# 3. Consulta sob demanda ao provedor (o que o suporte faria em seguida).
curl -s -X POST "localhost:3000/charges/$ID/check" -H 'X-Producer-Slug: loja-ana'
```

## O que sei (fatos dos dados)

- 10:02:41 — o banco registrou o Pix como `CONFIRMADO` (`ref=TX-1001`,
  `valor=19700` centavos).
- 10:02:42 — a cobrança foi criada no gateway com `status=PENDENTE`.
- 10:03:05 — deveria existir um aviso `payment.approved`, mas **nenhum envio
  está registrado** no gateway.
- 10:09:15 — nova consulta: a cobrança continua `PENDENTE`, sem mudança.
- No simulador: `GET /charges/:id/webhooks` → `{"deliveries":[]}` (nenhuma
  tentativa registrada) e a linha do tempo mostra apenas `charge.created` e
  `charge.provider_pending`.

## O que suponho (hipótese)

- **H1 (mais provável):** a notificação do banco ao gateway chegou antes da
  cobrança existir, ou foi perdida — o evento `payment.approved` nunca nasceu
  porque a cobrança nunca saiu de `PENDENTE`. Quem confirma o Pix é o banco;
  o gateway só sabe se alguém lhe contar.
- **H2:** a cobrança `TX-1001` no banco é de **outro** pedido/produtor (cliente
  pagou outra coisa, ou o valor bate por coincidência).
- **H3:** o Pix foi pago **depois** da expiração da cobrança — o banco
  confirmou, mas a cobrança já estava fora da janela de credenciamento.

## O que preciso confirmar

1. O `ref=TX-1001` do banco bate com o `providerRef` desta cobrança? (No
   simulador: `providerRef` = `ch_7c7a4ab0…` — conferir no extrato.)
2. Existe alguma tentativa de notificação do banco para este pedido nos logs
   de ingestão (`webhook.payment.approved` ausente = H1)?
3. A cobrança está na janela de expiração (`expiresAt`) ou já expirou? (H3)
4. O comprovante do cliente tem o mesmo valor e o mesmo `ref`?

## Resposta à produtora

> Oi, Ana! Já olhei a cobrança da sua cliente: ela está registrada aqui como
> "aguardando" e **nenhuma confirmação chegou até a gente** — por isso o pedido
> não foi liberado. O Pix foi confirmado no banco, então ou a notificação
> para o nosso sistema se perdeu, ou o pagamento caiu em outra cobrança.
>
> Já acionei a conferência com o extrato do banco usando a referência da sua
> cliente. Assim que eu tiver a confirmação, o pedido é liberado e ela recebe
> o acesso. Se puder me mandar o horário exato e o valor do comprovante,
> acelero o cruzamento. Qualquer coisa eu te atualizo por aqui até o fim do
> dia.

## Ticket de escalonamento ao time técnico

```text
[Título] Pix confirmado no banco, cobrança PENDENTE sem evento payment.approved

Produtor: Loja Ana (slug: loja-ana)
Cobrança: ch_7c7a4ab07d214f1096a22152e3b837b3
Referência banco: TX-1001 · valor 19700 centavos · status_banco=CONFIRMADO
Horário: pagamento 10:02:41 · criação 10:02:42 · última consulta 10:09:15

Evidências:
- GET /charges/:id/webhooks → deliveries: [] (nenhuma tentativa registrada)
- GET /charges/:id/timeline  → charge.created, charge.provider_pending
- POST /charges/:id/check    → provedor responde "segue pendente"

Pedidos:
1. Procurar nos logs de ingestão se houve notificação para TX-1001 nesse
   intervalo (se não houver → perda de notificação do banco).
2. Conferir se o providerRef desta cobrança casa com TX-1001 no extrato.
3. Se confirmado, reprocessar o crédito manualmente e registrar a
   transição na linha do tempo.
```
