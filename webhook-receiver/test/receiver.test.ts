import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { signBody } from "../src/verify.js";

const SECRET = "whsec_lojaana_ficticio_nada_real";
const NOW = () => Math.floor(Date.now() / 1000);

function post(app: ReturnType<typeof createApp>, body: unknown) {
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    return request(app)
        .post("/webhook")
        .set("Content-Type", "application/json")
        .set("X-Signature", signBody(raw, SECRET))
        .set("X-Timestamp", String(NOW()))
        .send(raw);
}

const validEvent = (eventId = "EV-1001") => ({
    event_id: eventId,
    type: "payment.approved",
    created_at: new Date().toISOString(),
    attempt: 1,
    charge: { id: "ch_abc123", amount: 5000, method: "card", buyer: { name: "A***", email: "a***@example.com" } },
});

describe("webhook receiver (Etapa 3 Q3)", () => {
    let app: ReturnType<typeof createApp>;

    beforeAll(() => {
        // hangMs curto: o modo "slow" precisa segurar a resposta, mas sem
        // 11 s de espera real em cada execução da suíte.
        app = createApp({ secrets: [SECRET], hangMs: 300 });
    });

    afterAll(() => {
        delete process.env.WEBHOOK_SECRETS;
    });

    it("should reject a missing, stale or malformed timestamp", async () => {
        const raw = JSON.stringify(validEvent());
        const noTs = await request(app).post("/webhook").set("X-Signature", signBody(raw, SECRET)).send(raw);
        const stale = await request(app)
            .post("/webhook")
            .set("X-Signature", signBody(raw, SECRET))
            .set("X-Timestamp", String(NOW() - 600))
            .send(raw);
        const garbage = await request(app)
            .post("/webhook")
            .set("X-Signature", signBody(raw, SECRET))
            .set("X-Timestamp", "ontem")
            .send(raw);

        for (const res of [noTs, stale, garbage]) {
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("stale_timestamp");
        }
    });

    it("should reject a wrong signature without recording the event", async () => {
        const raw = JSON.stringify(validEvent("EV-bad"));
        const res = await request(app)
            .post("/webhook")
            .set("Content-Type", "application/json")
            .set("X-Signature", signBody(raw, "whsec_errada"))
            .set("X-Timestamp", String(NOW()))
            .send(raw);

        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("invalid_signature");
        const list = await request(app).get("/events");
        expect(list.body.events).toHaveLength(0);
    });

    it("should accept a correctly signed event", async () => {
        const res = await post(app, validEvent("EV-ok-1"));

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ received: true, event_id: "EV-ok-1" });
        const list = await request(app).get("/events");
        expect(list.body.events).toEqual([
            expect.objectContaining({
                eventId: "EV-ok-1",
                type: "payment.approved",
                chargeId: "ch_abc123",
                duplicates: 0,
            }),
        ]);
    });

    it("should ack a duplicate without recording it twice", async () => {
        await post(app, validEvent("EV-dup"));
        const again = await post(app, validEvent("EV-dup"));

        expect(again.status).toBe(200);
        expect(again.body).toEqual({ duplicate: true, event_id: "EV-dup" });
        const list = await request(app).get("/events");
        const stored = list.body.events.filter((event: { eventId: string }) => event.eventId === "EV-dup");
        expect(stored).toHaveLength(1);
        expect(stored[0].duplicates).toBe(1);
    });

    it("should reject JSON without event_id", async () => {
        const res = await post(app, { type: "payment.approved" });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("invalid_event");
    });

    it("should answer 500 in error500 mode without recording (retry reprocesses)", async () => {
        await request(app).post("/control").send({ mode: "error500" });
        const res = await post(app, validEvent("EV-500"));

        expect(res.status).toBe(500);
        const list = await request(app).get("/events");
        expect(list.body.events.some((event: { eventId: string }) => event.eventId === "EV-500")).toBe(false);

        await request(app).post("/control").send({ mode: "ok" });
    });

    it("should answer 301 in redirect mode (URL antiga, Caso C)", async () => {
        await request(app).post("/control").send({ mode: "redirect" });
        const res = await post(app, validEvent("EV-301"));

        expect(res.status).toBe(301);
        expect(res.headers.location).toBe("/webhook-novo");

        await request(app).post("/control").send({ mode: "ok" });
    });

    it("should hang above the gateway timeout in slow mode", async () => {
        await request(app).post("/control").send({ mode: "slow" });
        const startedAt = Date.now();
        const res = await post(app, validEvent("EV-slow"));
        const elapsed = Date.now() - startedAt;

        expect(res.status).toBe(200);
        expect(elapsed).toBeGreaterThanOrEqual(250); // segura a resposta (hangMs do modo)

        await request(app).post("/control").send({ mode: "ok" });
    });

    it("should expose health and control endpoints", async () => {
        const health = await request(app).get("/health");
        const control = await request(app).get("/control");

        expect(health.body).toEqual({ status: "ok", service: "webhook-receiver" });
        expect(control.body).toMatchObject({ mode: "ok" });

        const invalid = await post(app, { mode: "explodiu" });
        expect(invalid.status).toBe(400);
    });

    it("should escape event fields in the panel (XSS — mes classe do painel do provedor)", async () => {
        // event_id/type vêm do payload assinado: o painel escapa tudo antes
        // de montar o innerHTML (esc(e.eventId) etc. no template).
        const raw = JSON.stringify({ event_id: "<img onerror=alert(1)>", type: 'x"><script>' });
        const sent = await request(app)
            .post("/webhook")
            .set("Content-Type", "application/json")
            .set("X-Signature", signBody(raw, SECRET))
            .set("X-Timestamp", String(NOW()))
            .send(raw);

        expect(sent.status).toBe(200);
        const panel = await request(app).get("/");
        expect(panel.text).toContain("esc(e.eventId)");
        expect(panel.text).toContain("esc(e.type)");
        expect(panel.text).toContain("esc(e.chargeId");
        // O HTML servido nunca embute os eventos — chegam via /events (JSON)
        // e só entram no DOM escapados.
        expect(panel.text).not.toContain("<img onerror");
    });
});
