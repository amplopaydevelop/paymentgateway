import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app.js";
import { signWebhookBody } from "../src/lib/webhook-signature.js";
import { createWebhookDispatcher, type FetchLike } from "../src/modules/webhooks/dispatcher.js";
import { createTestDb, seedTestProducer, type TestDb } from "./helpers/test-db.js";
import { fakeProvider, type FakeProvider } from "./helpers/fake-provider.js";

interface CapturedCall {
    url: string;
    init: RequestInit;
}

function fakeFetch(handler: (url: string, init: RequestInit) => Response): { calls: CapturedCall[]; impl: FetchLike } {
    const calls: CapturedCall[] = [];
    const impl: FetchLike = async (url, init) => {
        calls.push({ url, init });
        return handler(url, init);
    };
    return { calls, impl };
}

const jsonResponse = (status: number) =>
    new Response(JSON.stringify({ ok: status < 400 }), { status, headers: { "Content-Type": "application/json" } });

describe("webhook signature (Etapa 3 Q1)", () => {
    it("should sign the exact raw body with HMAC-SHA256 hex", () => {
        const body = JSON.stringify({ event_id: "EV-1", attempt: 1 });

        // Formato padrão: HMAC-SHA256 em hex — qualquer verificador HMAC
        // (o do receptor, independente) recalcula e bate byte a byte.
        const expected = createHmac("sha256", "whsec_test").update(body).digest("hex");
        expect(signWebhookBody(body, "whsec_test")).toBe(expected);
        expect(signWebhookBody(body, "whsec_test")).toMatch(/^[0-9a-f]{64}$/);

        // Byte diferente ou segredo diferente = assinatura diferente.
        expect(signWebhookBody(`${body} `, "whsec_test")).not.toBe(expected);
        expect(signWebhookBody(body, "whsec_outro")).not.toBe(expected);
        expect(signWebhookBody("", "whsec_test")).not.toBe(signWebhookBody(body, "whsec_test"));
    });
});

describe("Etapa 3 — webhook ao produtor", () => {
    let db: TestDb;
    let provider: FakeProvider;
    let app: ReturnType<typeof createApp>;

    beforeAll(() => {
        db = createTestDb();
        provider = fakeProvider();
        app = createApp(db.prisma, { provider });
        return seedTestProducer(db.prisma);
    });

    afterAll(() => db.dispose());

    afterEach(async () => {
        provider.setRegisterResult({ kind: "pending" });
        provider.setLookup("pending");
        delete process.env.PIX_EXPIRES_MINUTES;
        // Zera a fila: deliveries pendentes de um teste entrariam no
        // processDue do próximo e poluiriam a contagem de chamadas.
        await db.prisma.webhookDelivery.updateMany({
            where: { status: "PENDENTE" },
            data: { status: "ENTREGUE", nextAttemptAt: null },
        });
    });

    const postCharge = (payload: object, key = randomUUID()) =>
        request(app).post("/charges").set("Idempotency-Key", key).set("X-Producer-Slug", "loja-ana").send(payload);

    const cardCharge = async () => {
        provider.setRegisterResult({ kind: "decided", status: "approved" });
        const res = await postCharge({
            amount: 5000,
            method: "card",
            buyerName: "Ana Ficticia",
            buyerEmail: "ana@example.com",
        });
        expect(res.status).toBe(201);
        return res.body.id as string;
    };

    const deliveriesOf = (chargeId: string) =>
        db.prisma.webhookDelivery.findMany({
            where: { chargeId },
            include: { attemptLogs: { orderBy: { attemptNumber: "asc" } } },
        });

    const dispatcher = (impl: FetchLike, retryDelaysMs = [30_000, 150_000]) =>
        createWebhookDispatcher(db.prisma, { fetchImpl: impl, retryDelaysMs, timeoutMs: 500 });

    it("should enqueue an approved event on a card charge born PAGO, masking the buyer", async () => {
        const chargeId = await cardCharge();

        const [delivery] = await deliveriesOf(chargeId);
        expect(delivery).toMatchObject({ type: "payment.approved", status: "PENDENTE", attempts: 0 });
        expect(delivery?.eventId).toMatch(/^EV-/);
        expect(delivery?.nextAttemptAt?.getTime()).toBeLessThanOrEqual(Date.now());

        const payload = JSON.parse(delivery?.payload ?? "{}") as Record<string, unknown>;
        expect(payload).not.toHaveProperty("attempt"); // attempt entra no envio, não no corpo gravado
        expect(payload.charge).toEqual({
            id: chargeId,
            amount: 5000,
            method: "card",
            buyer: { name: "A***", email: "a***@example.com" },
        });
        expect(delivery?.payload).not.toContain("Ana Ficticia"); // sem PII no evento
    });

    it("should not enqueue anything for a pix charge born PENDENTE", async () => {
        const res = await postCharge({ amount: 1970, method: "pix", buyerName: "Ana", buyerEmail: "ana@example.com" });

        expect(await deliveriesOf(res.body.id)).toHaveLength(0);
    });

    it("should enqueue payment.rejected when a provider callback rejects the charge", async () => {
        const created = await postCharge({
            amount: 1970,
            method: "pix",
            buyerName: "Ana",
            buyerEmail: "ana@example.com",
        });
        await request(app)
            .post("/provider-callbacks")
            .send({ eventId: `EV-${randomUUID()}`, type: "payment.rejected", chargeId: created.body.id, amount: 1970 });

        const [delivery] = await deliveriesOf(created.body.id);
        expect(delivery?.type).toBe("payment.rejected");
    });

    it("should enqueue payment.failed when a check closes the charge as FALHOU", async () => {
        provider.setRegisterResult({ kind: "unavailable", reason: "connection refused" });
        const created = await postCharge({
            amount: 5000,
            method: "card",
            buyerName: "Ana",
            buyerEmail: "ana@example.com",
        });
        provider.setLookup("unknown");

        await request(app).post(`/charges/${created.body.id}/check`).set("X-Producer-Slug", "loja-ana");

        const [delivery] = await deliveriesOf(created.body.id);
        expect(delivery?.type).toBe("payment.failed");
    });

    it("should not enqueue when a pix charge only expires (Caso A continues open)", async () => {
        process.env.PIX_EXPIRES_MINUTES = "0";
        const created = await postCharge({
            amount: 1970,
            method: "pix",
            buyerName: "Ana",
            buyerEmail: "ana@example.com",
        });

        await request(app).get(`/charges/${created.body.id}`).set("X-Producer-Slug", "loja-ana");

        expect(await deliveriesOf(created.body.id)).toHaveLength(0);
    });

    it("should deliver with HMAC headers, redirect manual and attempt injected", async () => {
        const chargeId = await cardCharge();
        const { calls, impl } = fakeFetch(() => jsonResponse(200));

        const sent = await dispatcher(impl).processDue();

        expect(sent).toBe(1);
        const call = calls[0];
        expect(call?.url).toBe("https://lojaana.example/hook");
        expect(call?.init.redirect).toBe("manual");
        const headers = call?.init.headers as Record<string, string>;
        const body = String(call?.init.body);
        expect(headers["X-Timestamp"]).toMatch(/^\d+$/);
        expect(Math.abs(Number(headers["X-Timestamp"]) - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(5);
        expect(headers["X-Signature"]).toBe(signWebhookBody(body, "whsec_lojaana_ficticio_nada_real"));
        expect(JSON.parse(body)).toMatchObject({ type: "payment.approved", attempt: 1 });

        const [delivery] = await deliveriesOf(chargeId);
        expect(delivery).toMatchObject({ status: "ENTREGUE", attempts: 1, nextAttemptAt: null });
        expect(delivery?.attemptLogs[0]).toMatchObject({ attemptNumber: 1, httpStatus: 200, outcome: "success" });
        const events = await db.prisma.timelineEvent.findMany({
            where: { entityId: chargeId, type: "webhook.attempt" },
        });
        expect(events).toHaveLength(1);
    });

    it("should schedule the next attempt 30 s after the first and 150 s after the second", async () => {
        const chargeId = await cardCharge();
        const { impl } = fakeFetch(() => jsonResponse(500));

        await dispatcher(impl).processDue();
        const [afterFirst] = await deliveriesOf(chargeId);
        expect(afterFirst).toMatchObject({ status: "PENDENTE", attempts: 1 });
        const gapOne = afterFirst!.nextAttemptAt!.getTime() - afterFirst!.lastAttemptAt!.getTime();
        expect(gapOne).toBe(30_000);

        // Força a segunda tentativa sem esperar o relógio.
        await db.prisma.webhookDelivery.updateMany({
            where: { id: afterFirst?.id },
            data: { nextAttemptAt: new Date() },
        });
        await dispatcher(impl).processDue();
        const [afterSecond] = await deliveriesOf(chargeId);
        expect(afterSecond?.attempts).toBe(2);
        const gapTwo = afterSecond!.nextAttemptAt!.getTime() - afterSecond!.lastAttemptAt!.getTime();
        expect(gapTwo).toBe(150_000);
    });

    it("should give up after 3 attempts on 500 and record every attempt (fila morta)", async () => {
        const chargeId = await cardCharge();
        const { calls, impl } = fakeFetch(() => jsonResponse(500));
        const disp = dispatcher(impl, [0, 0]);

        await disp.processDue();
        await disp.processDue();
        await disp.processDue();

        expect(calls).toHaveLength(3);
        expect(JSON.parse(String(calls[2]?.init.body)).attempt).toBe(3);
        const [delivery] = await deliveriesOf(chargeId);
        expect(delivery).toMatchObject({ status: "FALHOU", attempts: 3, nextAttemptAt: null });
        expect(delivery?.attemptLogs.map((log) => log.httpStatus)).toEqual([500, 500, 500]);
        expect(delivery?.attemptLogs.every((log) => log.outcome === "http_error")).toBe(true);
        const failed = await db.prisma.timelineEvent.findMany({
            where: { entityId: chargeId, type: "webhook.failed" },
        });
        expect(failed).toHaveLength(1);
        expect(JSON.parse(failed[0]!.data!).eventId).toBe(delivery!.eventId); // id do evento, não da delivery
    });

    it("should not follow a 301 and fail permanently (Caso C)", async () => {
        const chargeId = await cardCharge();
        const { calls, impl } = fakeFetch(
            () => new Response(null, { status: 301, headers: { Location: "/webhook-novo" } })
        );

        await dispatcher(impl, [0, 0]).processDue();

        expect(calls).toHaveLength(1); // URL mudou: uma tentativa e desiste
        expect(calls[0]?.init.redirect).toBe("manual");
        const [delivery] = await deliveriesOf(chargeId);
        expect(delivery?.attemptLogs[0]?.error).toContain("301");
        expect(delivery?.status).toBe("FALHOU");
    });

    it("should stop on the first attempt for a permanent 4xx", async () => {
        const chargeId = await cardCharge();
        const { calls, impl } = fakeFetch(() => jsonResponse(404));

        await dispatcher(impl, [0, 0]).processDue();

        expect(calls).toHaveLength(1);
        const [delivery] = await deliveriesOf(chargeId);
        expect(delivery).toMatchObject({ status: "FALHOU", attempts: 1, nextAttemptAt: null });
        expect(delivery?.attemptLogs[0]?.error).toContain("404");
    });

    it("should classify timeout and connection errors as retryable", async () => {
        const timeoutCharge = await cardCharge();
        const timeoutError = Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" });
        await dispatcher(async () => {
            throw timeoutError;
        }, [0, 0]).processDue();
        const [timeoutDelivery] = await deliveriesOf(timeoutCharge);
        expect(timeoutDelivery).toMatchObject({ status: "PENDENTE", attempts: 1 });
        expect(timeoutDelivery?.attemptLogs[0]).toMatchObject({ outcome: "timeout", httpStatus: null });

        provider.setRegisterResult({ kind: "decided", status: "approved" });
        const connCharge = await cardCharge();
        await dispatcher(async () => {
            throw new TypeError("fetch failed");
        }, [0, 0]).processDue();
        const [connDelivery] = await deliveriesOf(connCharge);
        expect(connDelivery?.attemptLogs[0]?.outcome).toBe("connection_error");
        expect(connDelivery?.status).toBe("PENDENTE");
    });

    it("should skip deliveries that are not due or no longer pending", async () => {
        const chargeId = await cardCharge();
        await db.prisma.webhookDelivery.updateMany({
            where: { chargeId },
            data: { nextAttemptAt: new Date(Date.now() + 60_000) },
        });
        const { calls, impl } = fakeFetch(() => jsonResponse(200));
        const disp = dispatcher(impl);

        const sentNow = await disp.processDue();
        await db.prisma.webhookDelivery.updateMany({ where: { chargeId }, data: { status: "ENTREGUE" } });
        const sentAfter = await disp.processDue();

        expect(sentNow).toBe(0);
        expect(sentAfter).toBe(0);
        expect(calls).toHaveLength(0);
    });

    it("should send a delivery only once under concurrent ticks", async () => {
        const chargeId = await cardCharge();
        const { calls, impl } = fakeFetch(() => jsonResponse(200));
        const disp = dispatcher(impl);
        const [delivery] = await deliveriesOf(chargeId);

        // Dois ticks/dispatchers disputando a mesma delivery (poll 1 s ×
        // timeout 10 s): o claim por CAS garante um único envio e um único
        // log de tentativa.
        await Promise.all([disp.sendDelivery(delivery!.id), disp.sendDelivery(delivery!.id)]);

        expect(calls).toHaveLength(1);
        const [after] = await deliveriesOf(chargeId);
        expect(after).toMatchObject({ status: "ENTREGUE", attempts: 1, cycleAttempts: 1 });
        expect(after?.attemptLogs).toHaveLength(1);
    });

    it("should restart the retry cycle on resend (T0, +30 s, +150 s)", async () => {
        const chargeId = await cardCharge();
        // 1ª tentativa morre permanente (404); a partir da retomada, 500
        // retryable para enxergar o espaçamento do novo ciclo.
        let calls = 0;
        const { impl } = fakeFetch(() => (++calls === 1 ? jsonResponse(404) : jsonResponse(500)));
        const disp = dispatcher(impl, [30_000, 150_000]);
        await disp.processDue();

        const [dead] = await deliveriesOf(chargeId);
        expect(dead).toMatchObject({ status: "FALHOU", attempts: 1, cycleAttempts: 1 });
        const resend = await request(app).post(`/webhooks/${dead!.id}/resend`).set("X-Producer-Slug", "loja-ana");
        expect(resend.status).toBe(200);

        // Ciclo zerado: a nova sequência começa em 1 e espera +30 s — sem
        // herdar o módulo do contador global (o bug do review).
        await disp.processDue();
        const [after] = await deliveriesOf(chargeId);
        expect(after).toMatchObject({ status: "PENDENTE", attempts: 2, cycleAttempts: 1 });
        expect(after!.nextAttemptAt!.getTime() - after!.lastAttemptAt!.getTime()).toBe(30_000);
        const resent = await db.prisma.timelineEvent.findMany({
            where: { entityId: chargeId, type: "webhook.resent" },
        });
        expect(resent).toHaveLength(1);
    });

    it("should resend a dead letter from the support endpoint, restarting the cycle", async () => {
        const chargeId = await cardCharge();
        const { calls, impl } = fakeFetch(() => jsonResponse(404));
        const disp = dispatcher(impl, [0, 0]);
        await disp.processDue();

        const resend = await request(app)
            .post(`/webhooks/${(await deliveriesOf(chargeId))[0]?.id}/resend`)
            .set("X-Producer-Slug", "loja-ana");

        expect(resend.status).toBe(200);
        expect(resend.body.delivery).toMatchObject({ status: "PENDENTE", attempts: 1 });
        expect(resend.body.delivery.nextAttemptAt).not.toBeNull();
        const resent = await db.prisma.timelineEvent.findMany({
            where: { entityId: chargeId, type: "webhook.resent" },
        });
        expect(resent).toHaveLength(1);

        await disp.processDue();
        const [delivery] = await deliveriesOf(chargeId);
        expect(delivery?.attemptLogs.map((log) => log.attemptNumber)).toEqual([1, 2]); // histórico preservado
        expect(calls).toHaveLength(2);
        // O corpo mostra o ciclo reiniciado (Etapa 3 Q2 — "reiniciando a sequência").
        expect(JSON.parse(String(calls[1]?.init.body)).attempt).toBe(1);
    });

    it("should guard resend with ownership and dead-letter status", async () => {
        const chargeId = await cardCharge();
        await seedTestProducer(db.prisma, "duda-infoprodutos");
        const [delivery] = await deliveriesOf(chargeId);

        const noSlug = await request(app).post(`/webhooks/${delivery?.id}/resend`);
        const foreign = await request(app)
            .post(`/webhooks/${delivery?.id}/resend`)
            .set("X-Producer-Slug", "duda-infoprodutos");
        const notFailed = await request(app)
            .post(`/webhooks/${delivery?.id}/resend`)
            .set("X-Producer-Slug", "loja-ana");
        const unknown = await request(app).post("/webhooks/ch_inexistente/resend").set("X-Producer-Slug", "loja-ana");

        expect(noSlug.status).toBe(404);
        expect(foreign.status).toBe(404);
        expect(notFailed.status).toBe(409); // PENDENTE, ainda não morreu
        expect(notFailed.body.error.code).toBe("not_failed");
        expect(unknown.status).toBe(404);
    });

    it("should list a charge's webhooks with attempt logs, scoped to the producer", async () => {
        const chargeId = await cardCharge();
        await dispatcher(fakeFetch(() => jsonResponse(500)).impl, [0, 0]).processDue();

        const list = await request(app).get(`/charges/${chargeId}/webhooks`).set("X-Producer-Slug", "loja-ana");
        const foreign = await request(app)
            .get(`/charges/${chargeId}/webhooks`)
            .set("X-Producer-Slug", "duda-infoprodutos");
        const missing = await request(app).get("/charges/ch_inexistente/webhooks").set("X-Producer-Slug", "loja-ana");

        expect(list.status).toBe(200);
        expect(list.body.deliveries).toHaveLength(1);
        expect(list.body.deliveries[0]).toMatchObject({
            type: "payment.approved",
            status: "PENDENTE",
            attempts: 1,
            cycleAttempts: 1,
        });
        expect(list.body.deliveries[0].attemptLogs[0]).toMatchObject({
            attempt: 1,
            httpStatus: 500,
            outcome: "http_error",
        });
        expect(typeof list.body.deliveries[0].attemptLogs[0].durationMs).toBe("number");
        expect(foreign.status).toBe(404);
        expect(missing.status).toBe(404);
    });

    it("should return the charge timeline in order, scoped to the producer", async () => {
        const chargeId = await cardCharge();
        await dispatcher(fakeFetch(() => jsonResponse(500)).impl, [0, 0]).processDue();

        const timeline = await request(app).get(`/charges/${chargeId}/timeline`).set("X-Producer-Slug", "loja-ana");
        const foreign = await request(app)
            .get(`/charges/${chargeId}/timeline`)
            .set("X-Producer-Slug", "duda-infoprodutos");
        const missing = await request(app).get("/charges/ch_inexistente/timeline").set("X-Producer-Slug", "loja-ana");

        expect(timeline.status).toBe(200);
        const types = timeline.body.timeline.map((event: { type: string }) => event.type);
        expect(types).toContain("charge.created");
        expect(types).toContain("webhook.attempt");
        // Ordem cronológica preservada (a tela desenha de cima para baixo).
        const timestamps = timeline.body.timeline.map((event: { at: string }) => event.at);
        expect([...timestamps].sort()).toEqual(timestamps);
        const attempt = timeline.body.timeline.find((event: { type: string }) => event.type === "webhook.attempt");
        expect(attempt.data).toMatchObject({ attempt: 1, outcome: "http_error" });
        expect(foreign.status).toBe(404);
        expect(missing.status).toBe(404);
    });

    it("should keep the timeline readable when an event row is corrupted", async () => {
        const chargeId = await cardCharge();
        await db.prisma.timelineEvent.create({
            data: {
                entityType: "charge",
                entityId: chargeId,
                type: "charge.custom",
                message: "linha corrompida",
                data: "{nao-e-json",
            },
        });

        const timeline = await request(app).get(`/charges/${chargeId}/timeline`).set("X-Producer-Slug", "loja-ana");

        // Uma linha com JSON quebrado vira data: null — o resto continua 200.
        expect(timeline.status).toBe(200);
        const corrupted = timeline.body.timeline.find((event: { type: string }) => event.type === "charge.custom");
        expect(corrupted.data).toBeNull();
        const types = timeline.body.timeline.map((event: { type: string }) => event.type);
        expect(types).toContain("charge.created");
    });

    it("should break timeline ties deterministically by id", async () => {
        const chargeId = await cardCharge();
        const sameInstant = new Date("2026-12-04T12:00:00.000Z");
        // Inserido na ordem z → a; com mesmo createdAt o SQLite não garante
        // ordem — o tie-break por id deve devolver a → z.
        await db.prisma.timelineEvent.createMany({
            data: [
                {
                    id: "ctie_z",
                    entityType: "charge",
                    entityId: chargeId,
                    type: "z.event",
                    message: "z",
                    createdAt: sameInstant,
                },
                {
                    id: "ctie_a",
                    entityType: "charge",
                    entityId: chargeId,
                    type: "a.event",
                    message: "a",
                    createdAt: sameInstant,
                },
            ],
        });

        const timeline = await request(app).get(`/charges/${chargeId}/timeline`).set("X-Producer-Slug", "loja-ana");

        expect(timeline.status).toBe(200);
        const types = timeline.body.timeline.map((event: { type: string }) => event.type);
        expect(types.indexOf("a.event")).toBeGreaterThanOrEqual(0);
        expect(types.indexOf("a.event")).toBeLessThan(types.indexOf("z.event"));
    });
});
