# Payment Gateway AmploPay · Desafio: simule um gateway

Teste técnico do processo seletivo para **Suporte Técnico e Desenvolvimento**.

Você vai construir um **simulador de gateway de pagamentos**, pequeno e rodando na sua máquina. Tudo é fictício. O objetivo é mostrar que você **entende o caminho do dinheiro**: da cobrança ao saque, e o que acontece quando algo dá errado.

## Sobre a AmploPay

A **AmploPay** é uma plataforma de **gateway de pagamentos e checkout** para negócios digitais que vendem em alto volume. Cuidamos do caminho do dinheiro: da hora em que o comprador paga até o produtor poder sacar o que vendeu.

Para os produtores de conteúdo (quem vende cursos, mentorias e outros produtos digitais), isso significa acompanhar vendas, consultar saldo e pedir saque, pelo painel ou pelo aplicativo. Por trás disso existe muita tecnologia, e também gente que ajuda o produtor quando algo não sai como esperado. É nesse trabalho que entra a vaga de **Suporte Técnico e Desenvolvimento**.

### Como é trabalhar aqui

Nosso clima é **leve e despojado**: café, suco e refrigerante à vontade, pacoquinha na copa e marmita no almoço. Mas o foco é **resultado**.

O que valorizamos no dia a dia:
- **Gente que pensa e fala.** Queremos ouvir todo mundo, e cada pessoa pode trazer ideias para melhorar o jeito como trabalhamos.
- **Palavra cumprida.** Se você disse "vou ver isso", dá retorno, mesmo que ainda não tenha resolvido.
- **Franqueza com respeito.** Discordâncias se resolvem direto com a pessoa, nunca pelas costas.
- **Assumir o erro logo.** Erro assumido se resolve rápido; erro escondido vira problema.
- **Cuidado com o que é dos outros:** o dinheiro e as informações dos nossos clientes, e o espaço dos colegas.
- **Disciplina com horário e combinados.** Levamos a sério pontualidade e aviso antecipado.

### Conheça a AmploPay
- Site: https://www.amplopay.com.br/#sobre
- Instagram: https://instagram.com/amplopay
- Aplicativo: https://apps.apple.com/mx/app/amplopay/id6748853266

> Este repositório faz parte de um processo seletivo. Todos os dados, nomes e valores usados aqui são **fictícios**.

Neste desafio você vai montar, em pequeno, o tipo de sistema que está por trás de uma plataforma como a nossa, para mostrar que entende por onde o dinheiro passa.

## O que você entrega
1. **`ESPECIFICACAO.md`**: suas respostas às 15 perguntas abaixo (3 por etapa). Escreva **antes** de programar. É a sua especificação.
2. **O simulador rodando localmente**, com um README próprio de no máximo 3 comandos para subir.
3. **Os casos de [`CASOS.md`](CASOS.md) reproduzidos** no simulador (A, B e C no mínimo).
4. **`LEIAME.md`** com suas fontes e onde você usou IA.
5. **Uma call individual** na segunda, 07/12, para você apresentar a solução (veja "Call individual").

## Datas
| O quê | Quando |
|---|---|
| Início | 30/11, às 17:05 |
| Dúvidas pelas Issues | até 03/12, às 17:05 |
| **Entrega** (repositório privado) | **04/12, às 17:05** |
| **Call individual** | **07/12**, em horário combinado com cada candidato |

Carga estimada: **10 a 12 horas**, que você distribui como preferir.

## Regras
- **IA permitida**, desde que você declare onde usou em `LEIAME.md` e consiga explicar cada parte na call.
- **Tudo local e gratuito.** Sem provedor de pagamento real, sem chave ou senha real, sem dado real de pessoa ou empresa. Use CPFs, nomes e e-mails inventados.
- **Dúvidas sobre o teste:** abra uma *Issue* neste repositório, com a label `dúvida`. Respondemos em até 1 dia útil. A resposta é pública para todos terem a mesma informação, então **não escreva sua solução** nem dados pessoais na pergunta.
- **Dúvidas sobre o processo** (prazo, acesso): amplopaydevelop@gmail.com
- **Não haverá reuniões antes da call individual.** Toda dúvida passa pelas Issues ou pelo e-mail.

## Ambiente
- **Onde roda:** na sua máquina. Docker é opcional.
- **Linguagem e frameworks: livres.** Sugestões simples:
  - Backend: Node.js (Express ou Fastify) ou Python (FastAPI).
  - Banco: SQLite (um arquivo, sem instalar nada).
  - Frontend: HTML + JavaScript puro, ou React com Vite.
  - Testes de API: Postman ou `curl`.
- **Dinheiro sempre em inteiro, em centavos** (R$ 19,70 vira `1970`).

## As três partes do simulador
1. **Backend (o gateway):** a API que cria cobranças, fala com o provedor, avisa o produtor e controla saldo e saque.
2. **Frontend:**
   - **Checkout:** onde o "comprador" vê a cobrança.
   - **Painel do produtor:** vendas, saldo, saque.
   - **Tela de suporte:** busca por ID e mostra a **linha do tempo** de uma cobrança ou saque (eventos, tentativas de webhook, lançamentos de saldo). *É a tela mais importante para esta vaga.*
3. **Provedor falso:** um módulo ou página que faz o papel do banco ou adquirente, com botões para **pagar um Pix, aprovar ou recusar um cartão, atrasar, não responder (timeout) e dar erro 500**.

```
Comprador → Checkout → GATEWAY → Provedor (falso)
                          │
                          ├→ avisa o Produtor (webhook assinado)
                          ├→ lança no saldo do Produtor (com taxa)
                          └→ Produtor pede saque → Provedor (falso)
```

## As 5 etapas
Para **cada etapa**, responda as 3 perguntas em `ESPECIFICACAO.md` (3 a 6 linhas cada) e implemente o simulador seguindo as respostas. Se a resposta mudar enquanto você programa, registre a mudança.

### Etapa 1: Cobrança
**No mundo real:** o produtor pede uma cobrança. O gateway devolve um ID, o status "pendente" e a forma de pagar (por exemplo, um código Pix).
**Como simular:** `POST /charges` (valor em centavos, método, comprador fictício) e `GET /charges/{id}`. Aceite o cabeçalho `Idempotency-Key`.
**Perguntas:**
1. Quais informações mínimas uma cobrança precisa ter, e por que guardar o valor como inteiro em centavos?
2. Quais estados a cobrança pode ter? Quais transições são permitidas e quais nunca podem acontecer?
3. O que acontece se o produtor enviar o mesmo pedido de cobrança duas vezes (clicou 2x, ou deu timeout e tentou de novo)?

### Etapa 2: Pagamento e provedor
**No mundo real:** o Pix é confirmado **depois**, por aviso do banco. O cartão responde na hora. O provedor pode demorar, recusar ou nem responder.
**Como simular:** o Provedor falso expõe "pagar Pix", "aprovar/recusar cartão", "atrasar" e "timeout". O gateway recebe o resultado e atualiza a cobrança.
**Perguntas:**
1. Qual é a diferença entre Pix e cartão no seu fluxo (quem avisa quem, e quando)?
2. Se o provedor não responder dentro do seu limite de tempo, qual é o estado da cobrança e por que **não** marcá-la como "falhou"?
3. Como você evita processar duas vezes o mesmo aviso do provedor?

### Etapa 3: Aviso ao produtor (webhook)
**No mundo real:** o gateway faz um `POST` no endereço do produtor, assinado. Se o produtor estiver fora do ar, o gateway tenta de novo.
**Como simular:** um receptor local do "produtor" (um servidor pequeno) que você liga e desliga. Assinatura com HMAC (segredo e `X-Signature`). Até 3 tentativas com espera crescente. Log das tentativas e botão "reenviar".
**Perguntas:**
1. Quais informações vão no evento, e como o produtor sabe que ele veio do gateway e não de um impostor?
2. Quantas vezes tentar de novo, com que intervalo, e o que fazer quando as tentativas acabam?
3. Como o produtor evita processar o mesmo evento duas vezes? E o que muda se ele responder 301, 500 ou muito devagar?

### Etapa 4: Saldo, taxas e conciliação
**No mundo real:** uma venda aprovada vira saldo do produtor (possivelmente "a liberar" por alguns dias), menos a taxa. Gateway e provedor precisam concordar.
**Como simular:** uma tabela de **lançamentos** (crédito e débito, nunca apagados). Saldo = soma dos lançamentos. Taxa de percentual + valor fixo. Saldo disponível x a liberar. Um relatório que compara gateway e provedor.
**Perguntas:**
1. Por que guardar lançamentos em vez de só atualizar um número de saldo?
2. Dê um exemplo numérico de taxa e valor líquido de uma venda, e diga quando esse dinheiro fica disponível.
3. Como descobrir que gateway e provedor discordam (por exemplo, "pago no provedor, pendente aqui")?

### Etapa 5: Saque
**No mundo real:** o produtor pede um saque. O gateway reserva o saldo e chama o provedor. O resultado pode ser sucesso, recusa ou **desconhecido** (nenhuma resposta).
**Como simular:** `POST /withdrawals` com `Idempotency-Key`. Reserva do saldo como lançamento pendente. O Provedor falso responde "ok", "recusa" ou "timeout". Consulta posterior ao provedor pela chave de idempotência.
**Perguntas:**
1. O que acontece com o saldo do produtor desde o pedido até a conclusão, em cada desfecho (sucesso, recusa, desconhecido)?
2. Quando o provedor não responde, qual é o estado do saque e por que **não** devolver o saldo na hora?
3. Como evitar pagar duas vezes o mesmo saque, e como o suporte descobre o desfecho real?

## O que é mínimo
- **Obrigatório:** etapas 1, 2 e 3 funcionando, a tela de suporte e os casos A e C.
- **Desejável:** etapas 4 e 5 e o caso B.
- **Bônus (opcional):** estorno e disputa (chargeback), sem perguntas obrigatórias.

Responda **as 15 perguntas mesmo que não implemente tudo**. Dizer "não deu tempo de codar a etapa 5, mas o desenho é este" vale ponto.

## Cronograma sugerido
| Quando | O que fazer |
|---|---|
| Dia 1 (30/11 a 01/12) | Leia tudo. Responda as 15 perguntas em `ESPECIFICACAO.md` e desenhe o fluxo. Faça um commit. |
| Dia 2 (01/12 a 02/12) | Backend das etapas 1 a 3 e o Provedor falso. |
| Dia 3 (02/12 a 03/12) | Frontend e tela de suporte. Etapas 4 e 5 se der. Reproduza os casos de `CASOS.md`. Último dia para dúvidas. |
| Dia 4 (03/12 a 04/12) | Finalize, revise e faça a **entrega** até 04/12, 17:05. |
| 07/12 | **Call individual.** |

## Call individual (07/12)
Cada candidato terá uma call de cerca de 60 minutos, em horário combinado com você. A parte técnica dura cerca de 25 minutos:
- **Demonstração (15 min):** mostre o simulador funcionando e a tela de suporte com os casos. Inclua "o que eu não consegui e por quê".
- **Perguntas (10 min):** vamos perguntar o "por quê" de decisões da sua especificação e do seu código, e como você usou IA.

O restante da call é uma conversa sobre o fit cultural (veja o repositório `fitcultural`).

## Como entregar
1. Clique em **Use this template → Create a new repository** e crie um repositório **privado** com o nome `teste-suporte-seunome`.
2. Em Settings → Collaborators, convide a conta **amplopaydevelop**.
3. Faça seus commits lá. A versão que vale é a de **04/12, 17:05**.

Não faça fork público nem pull request neste repositório.

## Referências para estudar
Sugestões de leitura. Não são obrigatórias e não são a "resposta certa". Confira sempre a data e a fonte.
- Gateway, adquirente e subadquirente: https://conteudo.stone.com.br/gateway-de-pagamento/ · https://hotmart.com/pt-br/blog/gateway-de-pagamento
- Idempotência, ciclo de vida do pagamento e webhooks: https://docs.stripe.com/api/idempotent_requests · https://docs.stripe.com/payments/payment-intents
- Pix e devolução (MED): https://blog.nubank.com.br/mecanismo-especial-de-devolucao-pix-como-funciona/ · FAQ do Banco Central: https://www.bcb.gov.br/meubc/faqs/p/o-que-e-e-como-funciona-o-mecanismo-especial-de-devolucao-med

## Como avaliamos
Especificação e respostas (30), simulador funcionando (25), casos reproduzidos e tela de suporte (20), call de apresentação (15), honestidade sobre limites e uso de IA (10). Dizer "não sei, preciso confirmar" vale mais do que afirmar sem prova.

Boa sorte!