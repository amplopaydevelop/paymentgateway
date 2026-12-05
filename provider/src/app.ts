import { randomUUID } from "node:crypto";
import express, { type Response } from "express";
import {
    BEHAVIOR_MODES,
    decidePayment,
    decideWithdrawal,
    getBehavior,
    getPayment,
    getWithdrawal,
    listPayments,
    listWithdrawals,
    registerPayment,
    registerWithdrawal,
    setBehavior,
    type BehaviorMode,
    type PaymentRecord,
    type WithdrawalRecord,
} from "./store.js";

export interface ProviderAppOptions {
    /** Envia o aviso de pagamento ao gateway; injetável para teste. */
    notify?: (event: ProviderEvent) => Promise<boolean>;
    /** URL do endpoint de callbacks do gateway. */
    callbackUrl?: string;
    /** Quanto o modo "timeout" segura a resposta (default 60 s). */
    hangMs?: number;
}

export interface ProviderEvent {
    eventId: string;
    type: "payment.approved" | "payment.rejected";
    chargeId: string;
    amount: number;
}

const DEFAULT_CALLBACK_URL = "http://localhost:3000/provider-callbacks";
const DEFAULT_HANG_MS = 60_000;

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpNotify(callbackUrl: string): (event: ProviderEvent) => Promise<boolean> {
    return async (event) => {
        try {
            const res = await fetch(callbackUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(event),
            });
            return res.ok;
        } catch {
            return false;
        }
    };
}

function errorBody(code: string, message: string) {
    return { error: { code, message } };
}

function isValidChargeId(value: unknown): value is string {
    // Formato do gateway (ch_ + 32 hex): rejeita qualquer string que possa
    // quebrar o painel — POST /payments é aberto e o chargeId vira innerHTML.
    return typeof value === "string" && /^ch_[0-9a-f]{32}$/.test(value);
}

function isValidAmount(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isValidMethod(value: unknown): value is "pix" | "card" {
    return value === "pix" || value === "card";
}

function validateRegistration(
    body: unknown
): { ok: true; value: { chargeId: string; amount: number; method: string } } | { ok: false } {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        return { ok: false };
    }
    const raw = body as Record<string, unknown>;
    const ok = isValidChargeId(raw.chargeId) && isValidAmount(raw.amount) && isValidMethod(raw.method);
    return ok
        ? {
              ok: true,
              value: {
                  chargeId: raw.chargeId as string,
                  amount: raw.amount as number,
                  method: raw.method as "pix" | "card",
              },
          }
        : { ok: false };
}

function resolveCallbackUrl(option?: string): string {
    return option ?? process.env.GATEWAY_CALLBACK_URL ?? DEFAULT_CALLBACK_URL;
}

/**
 * Responde ao gateway conforme o comportamento escolhido no painel:
 * cartão decide na mesma resposta; Pix nasce pendente e o desfecho vem do
 * botão "pagar Pix" (callback). "timeout" efetiva e esconde a resposta.
 */
async function respondRegistration(
    res: Response,
    record: PaymentRecord,
    mode: BehaviorMode,
    delayMs: number,
    hangMs: number
): Promise<void> {
    if (record.status !== "pending") {
        // Já decidido (re-registro): devolve o desfecho sem reaplicar behavior.
        res.json({ chargeId: record.chargeId, status: record.status });
        return;
    }
    if (mode === "timeout") {
        decidePayment(record.chargeId, "approved");
        // "Processa" mas esconde a resposta — o gateway desiste (Caso B:
        // o provedor efetivou e a resposta se perdeu).
        await sleep(hangMs);
        res.json({ chargeId: record.chargeId, status: "approved" });
        return;
    }
    if (mode === "error500") {
        res.status(500).json(errorBody("provider_error", "erro simulado do provedor"));
        return;
    }
    if (mode === "delay") {
        await sleep(delayMs);
    }
    if (record.method === "card") {
        const status = mode === "reject" ? "rejected" : "approved";
        decidePayment(record.chargeId, status);
        res.json({ chargeId: record.chargeId, status });
        return;
    }
    res.status(201).json({ chargeId: record.chargeId, status: "pending" });
}

async function decideAndNotify(
    record: PaymentRecord,
    status: "approved" | "rejected",
    notify: (event: ProviderEvent) => Promise<boolean>
): Promise<boolean> {
    decidePayment(record.chargeId, status);
    return notify({
        eventId: `EV-${randomUUID()}`,
        type: status === "approved" ? "payment.approved" : "payment.rejected",
        chargeId: record.chargeId,
        amount: record.amount,
    });
}

/**
 * Responde ao registro de saque conforme o comportamento escolhido — mesmo
 * desenho de `respondRegistration`: o modo "timeout" efetiva o saque e
 * esconde a resposta (é o que reproduce o Caso B no gateway).
 */
async function respondWithdrawal(
    res: Response,
    record: WithdrawalRecord,
    mode: BehaviorMode,
    delayMs: number,
    hangMs: number
): Promise<void> {
    if (record.status !== "processing") {
        // Re-registro (mesma chave): devolve o desfecho já dado.
        res.json({ idempotencyKey: record.idempotencyKey, status: record.status, amount: record.amount });
        return;
    }
    if (mode === "timeout") {
        // Aceita mas não responde a tempo: o registro segue processando e o
        // gateway fica sem desfecho (é o que mantém AGUARDANDO_RESPOSTA —
        // Caso B). A resposta, quando enfim sai, ninguém está esperando.
        await sleep(hangMs);
        res.json({ idempotencyKey: record.idempotencyKey, status: record.status, amount: record.amount });
        return;
    }
    if (mode === "error500") {
        res.status(500).json(errorBody("provider_error", "erro simulado do provedor"));
        return;
    }
    if (mode === "delay") {
        await sleep(delayMs);
    }
    const status = mode === "reject" ? "rejected" : "concluded";
    decideWithdrawal(record.idempotencyKey, status);
    res.status(201).json({ idempotencyKey: record.idempotencyKey, status, amount: record.amount });
}

export function createApp(options: ProviderAppOptions = {}) {
    const callbackUrl = resolveCallbackUrl(options.callbackUrl);
    const notify = options.notify ?? httpNotify(callbackUrl);
    const hangMs = options.hangMs ?? DEFAULT_HANG_MS;
    const app = express();

    app.use(express.json());

    app.get("/health", (_req, res) => {
        res.json({ status: "ok", service: "provider-fake" });
    });

    // O gateway registra a cobrança aqui; cartão decide na mesma resposta,
    // Pix responde pendente (DECISOES 31).
    app.post("/payments", async (req, res) => {
        const parsed = validateRegistration(req.body);
        if (!parsed.ok) {
            res.status(400).json(errorBody("invalid_registration", "chargeId, amount inteiro e method pix|card"));
            return;
        }
        const record = registerPayment(parsed.value);
        const behavior = getBehavior();
        await respondRegistration(res, record, behavior.mode, behavior.delayMs, hangMs);
    });

    app.get("/payments", (_req, res) => {
        res.json({ payments: listPayments() });
    });

    app.get("/payments/:chargeId", (req, res) => {
        const record = getPayment(req.params.chargeId ?? "");
        if (!record) {
            res.status(404).json(errorBody("payment_not_found", "pagamento não encontrado"));
            return;
        }
        res.json({ chargeId: record.chargeId, status: record.status, amount: record.amount });
    });

    // Simula o comprador pagando por Pix: aprova e avisa o gateway (callback
    // com event_id único — o gateway deduplica).
    app.post("/payments/:chargeId/pay", async (req, res) => {
        const record = getPayment(req.params.chargeId ?? "");
        if (!record) {
            res.status(404).json(errorBody("payment_not_found", "pagamento não encontrado"));
            return;
        }
        const notified = await decideAndNotify(record, "approved", notify);
        res.json({ chargeId: record.chargeId, status: record.status, notified });
    });

    // Decide um pagamento pendente (cartão preso por timeout/erro) e avisa.
    app.post("/payments/:chargeId/decide", async (req, res) => {
        const status = (req.body as Record<string, unknown> | undefined)?.status;
        if (status !== "approved" && status !== "rejected") {
            res.status(400).json(errorBody("invalid_status", 'status: "approved" | "rejected"'));
            return;
        }
        const record = getPayment(req.params.chargeId ?? "");
        if (!record) {
            res.status(404).json(errorBody("payment_not_found", "pagamento não encontrado"));
            return;
        }
        const notified = await decideAndNotify(record, status, notify);
        res.json({ chargeId: record.chargeId, status: record.status, notified });
    });

    // Saque do produtor: o provedor deduplica por idempotency key e decide
    // conforme o comportamento (approve → concluded, reject → rejected,
    // timeout → conclui mas esconde a resposta — Caso B).
    app.post("/withdrawals", async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const key = body.idempotencyKey;
        const amount = body.amount;
        if (typeof key !== "string" || key.trim().length === 0 || key.length > 255 || !isValidAmount(amount)) {
            res.status(400).json(errorBody("invalid_withdrawal", "idempotencyKey e amount inteiro positivo"));
            return;
        }
        const record = registerWithdrawal({ idempotencyKey: key, amount });
        const behavior = getBehavior();
        await respondWithdrawal(res, record, behavior.mode, behavior.delayMs, hangMs);
    });

    app.get("/withdrawals", (_req, res) => {
        res.json({ withdrawals: listWithdrawals() });
    });

    app.get("/withdrawals/:idempotencyKey", (req, res) => {
        const record = getWithdrawal(req.params.idempotencyKey ?? "");
        if (!record) {
            res.status(404).json(errorBody("withdrawal_not_found", "saque não encontrado"));
            return;
        }
        res.json({ idempotencyKey: record.idempotencyKey, status: record.status, amount: record.amount });
    });

    // Decide manualmente um saque pendente (painel do operador) — é assim
    // que o Caso B fecha depois da espera.
    app.post("/withdrawals/:idempotencyKey/decide", (req, res) => {
        const status = (req.body as Record<string, unknown> | undefined)?.status;
        if (status !== "concluded" && status !== "rejected") {
            res.status(400).json(errorBody("invalid_decide", "status deve ser concluded ou rejected"));
            return;
        }
        const record = decideWithdrawal(req.params.idempotencyKey ?? "", status);
        if (!record) {
            res.status(404).json(errorBody("withdrawal_not_found", "saque não encontrado"));
            return;
        }
        res.json({ idempotencyKey: record.idempotencyKey, status: record.status, amount: record.amount });
    });

    app.get("/control", (_req, res) => {
        res.json({ behavior: getBehavior() });
    });

    app.post("/control", (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const mode = body.mode;
        if (typeof mode !== "string" || !(BEHAVIOR_MODES as readonly string[]).includes(mode)) {
            res.status(400).json(errorBody("invalid_mode", `mode: ${BEHAVIOR_MODES.join(" | ")}`));
            return;
        }
        const delayMs = typeof body.delayMs === "number" && body.delayMs >= 0 ? body.delayMs : undefined;
        res.json({ behavior: setBehavior({ mode: mode as BehaviorMode, delayMs }) });
    });

    app.get("/", (_req, res) => {
        res.type("html").send(panelHtml());
    });

    app.use((_req, res) => {
        res.status(404).json({ error: { code: "not_found", message: "rota não encontrada" } });
    });

    return app;
}

function panelHtml(): string {
    return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Provedor falso · AmploPay</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 2rem; color: #111; }
      button { margin: 0.2rem; padding: 0.4rem 0.8rem; cursor: pointer; }
      table { border-collapse: collapse; margin-top: 1rem; }
      td, th { border: 1px solid #ccc; padding: 0.4rem 0.7rem; text-align: left; }
      .hint { color: #555; font-size: 0.9rem; }
    </style>
  </head>
  <body>
    <h1>Provedor falso</h1>
    <p class="hint">Comportamento do <strong>próximo registro</strong> (Pix decide depois, pelo botão abaixo):</p>
    <div id="modes"></div>
    <p id="behavior" class="hint"></p>
    <h2>Pagamentos</h2>
    <table><thead><tr><th>cobrança</th><th>método</th><th>valor (centavos)</th><th>status</th><th></th></tr></thead>
    <tbody id="rows"></tbody></table>
    <h2>Saques</h2>
    <table><thead><tr><th>chave</th><th>valor (centavos)</th><th>status</th></tr></thead>
    <tbody id="wdrows"></tbody></table>
    <script>
      const modes = ["approve", "reject", "delay", "timeout", "error500"];
      const labels = { approve: "aprovar", reject: "recusar", delay: "atrasar", timeout: "não responder (timeout)", error500: "erro 500" };
      function esc(value) { return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
      // Id neutralizado no cliente: só sobrevive o formato do gateway (ch_ + hex),
      // independentemente do que o servidor devolva — fecha qualquer rota futura.
      function safeId(value) { return String(value).replace(/[^0-9a-f_]/g, "").slice(0, 40); }
      async function post(url, body) { await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); refresh(); }
      function setMode(mode) { post("/control", { mode, delayMs: 1000 }); }
      function pay(id) { post("/payments/" + encodeURIComponent(id) + "/pay", {}); }
      function decide(id, status) { post("/payments/" + encodeURIComponent(id) + "/decide", { status }); }
      async function refresh() {
        const { behavior } = await (await fetch("/control")).json();
        const list = await (await fetch("/payments")).json();
        const withdrawals = await (await fetch("/withdrawals")).json();
        document.getElementById("modes").innerHTML = modes.map((m) =>
          '<button onclick="setMode(' + "'" + m + "'" + ')">' + labels[m] + "</button>").join("");
        document.getElementById("behavior").textContent = "Modo atual: " + labels[behavior.mode];
        document.getElementById("rows").innerHTML = list.payments.map((p) => {
          const id = safeId(p.chargeId);
          let action = "";
          if (p.status === "pending" && p.method === "pix") action = '<button onclick="pay(' + "'" + id + "'" + ')">pagar Pix</button>';
          if (p.status === "pending" && p.method === "card") action =
            '<button onclick="decide(' + "'" + id + "'" + ', ' + "'approved'" + ')">aprovar</button>' +
            '<button onclick="decide(' + "'" + id + "'" + ', ' + "'rejected'" + ')">recusar</button>';
          return "<tr><td>" + id + "</td><td>" + esc(p.method) + "</td><td>" + esc(p.amount) + "</td><td>" + esc(p.status) +
            "</td><td>" + action + "</td></tr>";
        }).join("") || '<tr><td colspan="5">nenhum pagamento registrado ainda</td></tr>';
        document.getElementById("wdrows").innerHTML = withdrawals.withdrawals.map((w) =>
          "<tr><td>" + esc(w.idempotencyKey) + "</td><td>" + esc(w.amount) + "</td><td>" + esc(w.status) + "</td></tr>"
        ).join("") || '<tr><td colspan="3">nenhum saque registrado ainda</td></tr>';
      }
      refresh(); setInterval(refresh, 5000);
    </script>
  </body>
</html>`;
}
