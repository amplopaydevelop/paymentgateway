# Caso C — webhook não chega

> Reproduzido no simulador em 04/12/2026. IDs reais da execução local:
> cobrança `ch_57c5e2cd3a4e42fdb44913984b3a24ce` (produtor `duda-infoprodutos`,
> card R$ 99,00), entrega `cmx9h2cug0003eo9k4fwqq2h4` com tentativa HTTP 301.

## Como reproduzir (curl)

```bash
# 1. Provedor aprova; receptor passa a responder 301 (URL antiga).
curl -s -X POST localhost:4001/control -H 'Content-Type: application/json' -d '{"mode":"approve"}'
curl -s -X POST localhost:4002/control -H 'Content-Type: application/json' -d '{"mode":"redirect"}'

# 2. Venda aprovada → evento payment.approved enfileirado.
curl -s -X POST localhost:3000/charges \
  -H 'Content-Type: application/json' \
  -H 'X-Producer-Slug: duda-infoprodutos' \
  -H 'Idempotency-Key: caso-c-1' \
  -d '{"amount":9900,"method":"card","buyerName":"Comprador Caso C","buyerEmail":"comprador@example.com"}'
# → copie o "id" para $ID; o tick do dispatcher envia em ~5 s

# 3. Resultado: entrega FALHOU com 1 tentativa HTTP 301 (3xx não é seguido).
curl -s "localhost:3000/charges/$ID/webhooks" -H 'X-Producer-Slug: duda-infoprodutos'

# Reset do receptor para os próximos testes:
curl -s -X POST localhost:4002/control -H 'Content-Type: application/json' -d '{"mode":"ok"}'
```

## O que sei (fatos dos dados)

- O evento `payment.approved` (`EV-3001`) foi gerado com destino
  `http://duda.example/webhook`.
- Tentativa 1: resposta **301 (Moved Permanently)**.
- Tentativa 2: resposta **301**.
- Tentativa 3: resposta **301** → o gateway desistiu após 3 tentativas.
- No simulador (modo `redirect` do receptor): a entrega fica `FALHOU` com
  `attempt=1`, `httpStatus=301`, erro
  `redirecionado 301 (não seguido — URL mudou)` — o gateway **não segue**
  redirect, então classifica como falha permanente na primeira resposta
  (decisão 37). O enunciado usa 3 tentativas; a lógica e a conclusão são as
  mesmas: 3xx nunca vira `ENTREGUE`.

## O que suponho (hipótese)

- **H1 (mais provável):** o endpoint da produtora mudou de URL — 301 é
  resposta permanente indicando que o recurso foi movido; a URL antiga não
  recebe mais POST.
- **H2:** há um proxy/CDN/WAF na frente do endpoint dela respondendo 301
  (ex.: forçando `https`, ou redirecionando por geobloqueio), sem chegar
  no código dela.
- **H3:** o destino está com redirect de domínio antigo para o novo e ela
  não recebe porque o `Location` aponta para outro caminho.

## O que preciso confirmar

1. A URL cadastrada no painel ainda é a certa? (`http://` pode estar sendo
   redirecionado para `https://` → H2.)
2. Ela consegue receber POST nela? (Pedir para testar com `curl`/webhook.site
   — se lá recebe e daqui não, é o proxy.)
3. O `Location` do 301 aponta para onde? (Se for o novo endpoint dela, basta
   atualizar a URL no painel e reenviar.)

## Resposta à produtora

> Oi, Duda! Achei o motivo: o aviso está saindo daqui certinho, mas o endereço
> cadastrado na sua conta está respondendo **301 — "URL mudou"**, ou seja,
> ele está redirecionando em vez de receber. O nosso envio não segue
> redirecionamento, então ele é encerrado como falho.
>
> Duas coisas rápidas:
> 1. Confirme no painel qual é a URL atual do seu webhook (se você mudou de
>    domínio ou passou a usar `https`, essa é a causa).
> 2. Me manda a URL nova que eu já reprocesso o aviso pendente — a venda
>    está aprovada aqui, só falta chegar até você.
>
> Enquanto isso, nenhuma venda se perde: tudo fica registrado e eu consigo
> reenviar cada aviso assim que a URL estiver certa.

## Ticket de escalonamento ao time técnico

```text
[Título] Webhook payment.approved permanente (301) — endpoint da produtora mudou

Produtor: Duda Infoprodutos (slug: duda-infoprodutos)
Evento: EV-3001 (payment.approved) · destino http://duda.example/webhook
Cobrança: ch_57c5e2cd3a4e42fdb44913984b3a24ce · status PAGO
Entrega: cmx9h2cug0003eo9k4fwqq2h4 · status FALHOU · attempts 1/1

Evidências:
- GET /charges/:id/webhooks → attempt 1: HTTP 301, 25 ms,
  "redirecionado 301 (não seguido — URL mudou)"
- Sem retries: 3xx é falha permanente (não seguimos redirect — decisão 37)

Pedidos:
1. Confirmar com a produtora a URL nova e atualizar o cadastro.
2. Após atualizar, POST /webhooks/:id/resend para reiniciar o ciclo.
3. Melhoria (backlog): avisar a produtora no painel quando uma entrega
   morre por 3xx/4xx — hoje ela só descobre escrevendo ao suporte.
```
