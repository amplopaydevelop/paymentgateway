# Simulador de gateway AmploPay

Simulador local e **fictício** do caminho do dinheiro: cobrança → pagamento →
aviso ao produtor → saldo → saque. Nenhum dado real, nenhum provedor real.

## Como subir

```bash
npm install
npm run db:init -w backend   # cria .env, migra e semeia (3 produtores fictícios)
npm run dev
```

Abra <http://localhost:5173> — os quatro processos sobem juntos
(gateway `:3000`, provedor `:4001`, receptor `:4002`, frontend `:5173`).
