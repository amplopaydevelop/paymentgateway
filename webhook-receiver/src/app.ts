import express, { type NextFunction, type Request, type Response } from "express";
import { isValidTimestamp, verifyAgainstAnySecret } from "./verify.js";

export type ReceiverMode = "ok" | "error500" | "slow" | "redirect" | "offline";

export interface ReceiverOptions {
    /** Segredos aceitos (um por produtor); default: env WEBHOOK_SECRETS ou os do seed. */
    secrets?: string[];
    /** Quanto o modo "slow" segura a resposta (default 11 s — acima do timeout de 10 s do gateway). */
    hangMs?: number;
}

const DEFAULT_SECRETS = [
    "whsec_lojaana_ficticio_nada_real",
    "whsec_rafa_ficticio_nada_real",
    "whsec_duda_ficticio_nada_real",
];
const DEFAULT_HANG_MS = 11_000;

interface ReceivedEvent {
    eventId: string;
    type: string;
    chargeId: string | null;
    receivedAt: Date;
    duplicates: number;
    raw: string;
}

interface RawBodyRequest extends Request {
    rawBody?: string;
}

function parseSecrets(option?: string[]): string[] {
    if (option && option.length > 0) {
        return option;
    }
    const fromEnv = process.env.WEBHOOK_SECRETS;
    if (fromEnv && fromEnv.trim() !== "") {
        return fromEnv
            .split(",")
            .map((secret) => secret.trim())
            .filter(Boolean);
    }
    return DEFAULT_SECRETS;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveHangMs(): number {
    const value = Number(process.env.WEBHOOK_SLOW_MS);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_HANG_MS;
}

function errorBody(code: string, message: string) {
    return { error: { code, message } };
}

export function createApp(options: ReceiverOptions = {}) {
    const secrets = parseSecrets(options.secrets);
    const hangMs = options.hangMs ?? resolveHangMs();
    const events = new Map<string, ReceivedEvent>();
    let mode: ReceiverMode = "ok";

    const app = express();
    app.use(
        express.json({
            limit: "1mb",
            // Corpo bruto para o HMAC: assinar o parseado quebraria a verificação.
            verify: (req, _res, buf) => {
                (req as RawBodyRequest).rawBody = buf.toString("utf8");
            },
        })
    );

    app.get("/health", (_req, res) => {
        res.json({ status: "ok", service: "webhook-receiver" });
    });

    app.get("/events", (_req, res) => {
        res.json({
            events: [...events.values()]
                .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
                .map((event) => ({
                    eventId: event.eventId,
                    type: event.type,
                    chargeId: event.chargeId,
                    receivedAt: event.receivedAt.toISOString(),
                    duplicates: event.duplicates,
                })),
        });
    });

    app.get("/control", (_req, res) => {
        res.json({ mode, hangMs });
    });

    app.post("/control", (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const nextMode = body.mode;
        const modes: ReceiverMode[] = ["ok", "error500", "slow", "redirect", "offline"];
        if (typeof nextMode !== "string" || !modes.includes(nextMode as ReceiverMode)) {
            res.status(400).json(errorBody("invalid_mode", `mode: ${modes.join(" | ")}`));
            return;
        }
        mode = nextMode as ReceiverMode;
        res.json({ mode, hangMs });
    });

    app.get("/", (_req, res) => {
        res.type("html").send(panelHtml(mode, hangMs));
    });

    // Qualquer POST é um evento (o gateway pode apontar para qualquer caminho).
    app.use((req: RawBodyRequest, res: Response, next: NextFunction) => {
        if (req.method !== "POST") {
            res.status(404).json(errorBody("not_found", "rota não encontrada"));
            return;
        }
        void handleWebhook(req, res, mode, events, secrets, hangMs).catch(next);
    });

    return app;
}

async function handleWebhook(
    req: RawBodyRequest,
    res: Response,
    mode: ReceiverMode,
    events: Map<string, ReceivedEvent>,
    secrets: string[],
    hangMs: number
): Promise<void> {
    const raw = req.rawBody ?? "";
    if (!isValidTimestamp(req.get("X-Timestamp"))) {
        res.status(401).json(errorBody("stale_timestamp", "X-Timestamp fora da janela de 5 min"));
        return;
    }
    if (!verifyAgainstAnySecret(raw, secrets, req.get("X-Signature"))) {
        res.status(401).json(errorBody("invalid_signature", "HMAC não confere"));
        return;
    }
    const parsed = parseEvent(raw);
    if (!parsed) {
        res.status(400).json(errorBody("invalid_event", "JSON sem event_id"));
        return;
    }

    // Modos de falha respondem ANTES de gravar: o produtor caiu antes de
    // persistir, então o retry do gateway reprocessa o evento de verdade.
    if (mode === "offline") {
        // Simula o produtor desligado: conexão cai no meio.
        req.socket.destroy();
        return;
    }
    if (mode === "redirect") {
        // URL antiga (Caso C): 301 não é seguido pelo gateway.
        res.status(301).location("/webhook-novo").json(errorBody("moved", "endpoint mudou"));
        return;
    }
    if (mode === "error500") {
        res.status(500).json(errorBody("simulated_error", "erro simulado do produtor"));
        return;
    }

    // Persistência antes do ack: um retry encontra o dedup e recebe 200 —
    // inclusive no modo "slow", em que o gateway abortou mas o evento chegou.
    const duplicate = storeEvent(events, parsed);
    if (duplicate) {
        res.json({ duplicate: true, event_id: parsed.eventId });
        return;
    }
    if (mode === "slow") {
        // Resposta segura acima do timeout do gateway (10 s).
        await sleep(hangMs);
        res.json({ received: true, event_id: parsed.eventId });
        return;
    }
    res.json({ received: true, event_id: parsed.eventId });
}

interface ParsedEvent {
    eventId: string;
    type: string;
    chargeId: string | null;
    raw: string;
}

function parseEvent(raw: string): ParsedEvent | null {
    let body: unknown;
    try {
        body = JSON.parse(raw);
    } catch {
        return null;
    }
    if (body === null || typeof body !== "object") {
        return null;
    }
    const record = body as Record<string, unknown>;
    if (typeof record.event_id !== "string" || record.event_id.trim() === "") {
        return null;
    }
    const charge = record.charge as Record<string, unknown> | undefined;
    return {
        eventId: record.event_id,
        type: typeof record.type === "string" ? record.type : "desconhecido",
        chargeId: charge && typeof charge.id === "string" ? charge.id : null,
        raw,
    };
}

/** Registra por event_id ANTES do efeito (Etapa 3 Q3); true = já recebido. */
function storeEvent(events: Map<string, ReceivedEvent>, parsed: ParsedEvent): boolean {
    const existing = events.get(parsed.eventId);
    if (existing) {
        existing.duplicates += 1;
        return true;
    }
    events.set(parsed.eventId, {
        eventId: parsed.eventId,
        type: parsed.type,
        chargeId: parsed.chargeId,
        receivedAt: new Date(),
        duplicates: 0,
        raw: parsed.raw,
    });
    return false;
}

function panelHtml(mode: ReceiverMode, hangMs: number): string {
    return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Receptor de webhook · produtor fictício</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 2rem; color: #111; }
      button { margin: 0.2rem; padding: 0.4rem 0.8rem; cursor: pointer; }
      table { border-collapse: collapse; margin-top: 1rem; }
      td, th { border: 1px solid #ccc; padding: 0.4rem 0.7rem; text-align: left; }
      .hint { color: #555; font-size: 0.9rem; }
      .on { background: #ecfdf5; }
    </style>
  </head>
  <body>
    <h1>Receptor do produtor</h1>
    <p class="hint">Comportamento na próxima entrega (o gateway assina com HMAC e tenta 3×):</p>
    <div id="modes"></div>
    <p id="current" class="hint"></p>
    <h2>Eventos recebidos</h2>
    <table><thead><tr><th>event_id</th><th>tipo</th><th>cobrança</th><th>recebido em</th><th>duplicados</th></tr></thead>
    <tbody id="rows"></tbody></table>
    <script>
      const modes = ["ok", "error500", "slow", "redirect", "offline"];
      const labels = { ok: "ok (200)", error500: "erro 500", slow: "lento (" + ${hangMs} + " ms)", redirect: "301 (URL antiga)", offline: "desligado" };
      // Eventos vêm do payload assinado: nunca injetar cru no innerHTML.
      function esc(value) {
        return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      }
      async function setMode(mode) {
        await fetch("/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) });
        refresh();
      }
      async function refresh() {
        const control = await (await fetch("/control")).json();
        const list = await (await fetch("/events")).json();
        document.getElementById("modes").innerHTML = modes.map((m) =>
          '<button class="' + (control.mode === m ? "on" : "") + '" onclick="setMode(' + "'" + m + "'" + ')">' + labels[m] + "</button>").join("");
        document.getElementById("current").textContent = "Modo atual: " + labels[control.mode];
        document.getElementById("rows").innerHTML = list.events.map((e) =>
          "<tr><td>" + esc(e.eventId) + "</td><td>" + esc(e.type) + "</td><td>" + esc(e.chargeId || "-") + "</td><td>" + esc(e.receivedAt) +
          "</td><td>" + esc(e.duplicates) + "</td></tr>").join("") ||
          '<tr><td colspan="5">nenhum evento ainda</td></tr>';
      }
      refresh(); setInterval(refresh, 3000);
    </script>
  </body>
</html>`;
}
