import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app.js";
import { effectiveIdempotencyKey } from "../src/modules/charges/charges.service.js";
import { createTestDb, seedTestProducer, type TestDb } from "./helpers/test-db.js";
import { fakeProvider, type FakeProvider } from "./helpers/fake-provider.js";

describe("Etapa 2 — pagamento e provedor", () => {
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

    afterEach(() => {
        provider.setRegisterResult({ kind: "pending" });
        provider.setLookup("pending");
        delete process.env.PIX_EXPIRES_MINUTES;
    });

    const cardPayload = () => ({
        amount: 5000,
        method: "card",
        buyerName: "Comprador Fictício",
        buyerEmail: "comprador@example.com",
    });
    const pixPayload = () => ({ ...cardPayload(), amount: 1970, method: "pix" });

    const postCharge = (payload: object, key = randomUUID()) =>
        request(app).post("/charges").set("Idempotency-Key", key).set("X-Producer-Slug", "loja-ana").send(payload);

    const callback = (body: object) => request(app).post("/provider-callbacks").send(body);

    const check = (chargeId: string, slug = "loja-ana") =>
        request(app).post(`/charges/${chargeId}/check`).set("X-Producer-Slug", slug);

    const eventTypes = async (chargeId: string) => {
        const events = await db.prisma.timelineEvent.findMany({ where: { entityId: chargeId } });
        return events.map((event) => event.type);
    };

    it("should born PAGO when the provider approves a card synchronously", async () => {
        provider.setRegisterResult({ kind: "decided", status: "approved" });

        const res = await postCharge(cardPayload());

        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ status: "PAGO", providerRef: res.body.id });
        const charge = await db.prisma.charge.findUniqueOrThrow({ where: { id: res.body.id } });
        expect(charge.paidAt).not.toBeNull();
        const types = await eventTypes(res.body.id);
        expect(types).toHaveLength(2);
        expect(types).toContain("charge.created");
        expect(types).toContain("charge.status_changed");
    });

    it("should born RECUSADO with a failure reason when the provider rejects", async () => {
        provider.setRegisterResult({ kind: "decided", status: "rejected" });

        const res = await postCharge(cardPayload());

        expect(res.status).toBe(201);
        expect(res.body.status).toBe("RECUSADO");
        const charge = await db.prisma.charge.findUniqueOrThrow({ where: { id: res.body.id } });
        expect(charge.failureReason).toBe("recusado pelo provedor");
    });

    it("should born PENDENTE for pix and register it at the provider", async () => {
        const res = await postCharge(pixPayload());

        expect(res.status).toBe(201);
        expect(res.body.status).toBe("PENDENTE");
        expect(provider.registerCalls.at(-1)).toMatchObject({ chargeId: res.body.id, amount: 1970, method: "pix" });
    });

    it("should born AGUARDANDO_RESPOSTA when the provider does not answer", async () => {
        provider.setRegisterResult({ kind: "unavailable", reason: "timeout of 2000ms" });

        const res = await postCharge(pixPayload());

        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ status: "AGUARDANDO_RESPOSTA", providerRef: null });
        const types = await eventTypes(res.body.id);
        expect(types).toContain("charge.provider_unavailable");
    });

    it("should replay the original response without calling the provider again", async () => {
        provider.setRegisterResult({ kind: "decided", status: "approved" });
        const key = randomUUID();

        const first = await postCharge(cardPayload(), key);
        const callsAfterFirst = provider.registerCalls.length;
        const second = await postCharge(cardPayload(), key);

        expect(first.status).toBe(201);
        expect(second.status).toBe(200);
        expect(second.body.id).toBe(first.body.id);
        expect(second.body.status).toBe("PAGO");
        expect(provider.registerCalls).toHaveLength(callsAfterFirst);
    });

    it("should apply a provider callback that approves a pending pix", async () => {
        const created = await postCharge(pixPayload());

        const res = await callback({
            eventId: `EV-${randomUUID()}`,
            type: "payment.approved",
            chargeId: created.body.id,
            amount: 1970,
        });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ applied: true, status: "PAGO" });
        const charge = await db.prisma.charge.findUniqueOrThrow({ where: { id: created.body.id } });
        expect(charge.status).toBe("PAGO");
        expect(charge.paidAt).not.toBeNull();
        const stored = await db.prisma.providerCallback.findFirstOrThrow({
            where: { chargeId: created.body.id },
        });
        expect(stored.processedAt).not.toBeNull();
        expect(await eventTypes(created.body.id)).toContain("charge.status_changed");
    });

    it("should ignore a repeated callback with the same event_id", async () => {
        const created = await postCharge(pixPayload());
        const eventId = `EV-${randomUUID()}`;
        const body = { eventId, type: "payment.approved", chargeId: created.body.id, amount: 1970 };

        const first = await callback(body);
        const second = await callback(body);

        expect(first.body).toEqual({ applied: true, status: "PAGO" });
        expect(second.status).toBe(200);
        expect(second.body).toEqual({ duplicate: true });
        expect(await db.prisma.providerCallback.count({ where: { eventId } })).toBe(1);
        const changes = await db.prisma.timelineEvent.count({
            where: { entityId: created.body.id, type: "charge.status_changed" },
        });
        expect(changes).toBe(1);
    });

    it("should expire a past-due pix on GET and still accept a late approval (Caso A)", async () => {
        process.env.PIX_EXPIRES_MINUTES = "0";
        const created = await postCharge(pixPayload());

        const get = await request(app).get(`/charges/${created.body.id}`).set("X-Producer-Slug", "loja-ana");
        expect(get.body.status).toBe("EXPIRADO");

        const res = await callback({
            eventId: `EV-${randomUUID()}`,
            type: "payment.approved",
            chargeId: created.body.id,
            amount: 1970,
        });

        expect(res.body).toEqual({ applied: true, status: "PAGO" });
        expect(await eventTypes(created.body.id)).toContain("charge.status_changed");
    });

    it("should reject a callback whose amount diverges, keeping the charge untouched", async () => {
        const created = await postCharge(pixPayload());
        const eventId = `EV-${randomUUID()}`;

        const res = await callback({ eventId, type: "payment.approved", chargeId: created.body.id, amount: 999 });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("amount_mismatch");
        const charge = await db.prisma.charge.findUniqueOrThrow({ where: { id: created.body.id } });
        expect(charge.status).toBe("PENDENTE");
        const stored = await db.prisma.providerCallback.findUniqueOrThrow({ where: { eventId } });
        expect(stored.processedAt).toBeNull();
        expect(await eventTypes(created.body.id)).toContain("charge.callback_ignored");
    });

    it("should record but not apply a callback for an unknown charge", async () => {
        const eventId = `EV-${randomUUID()}`;

        const res = await callback({ eventId, type: "payment.approved", chargeId: "ch_nao_existe", amount: 1970 });

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("charge_not_found");
        const stored = await db.prisma.providerCallback.findUniqueOrThrow({ where: { eventId } });
        expect(stored.chargeId).toBeNull();
    });

    it("should respond 400 with field details when the callback body is invalid", async () => {
        const res = await callback({ eventId: "", type: "payment.pago", chargeId: "", amount: "x" });

        expect(res.status).toBe(400);
        expect(res.body.error.details.map((detail: { field: string }) => detail.field)).toEqual([
            "eventId",
            "type",
            "chargeId",
            "amount",
        ]);
    });

    it("should answer applied false when a second distinct event repeats the outcome", async () => {
        const created = await postCharge(pixPayload());
        await callback({
            eventId: `EV-${randomUUID()}`,
            type: "payment.approved",
            chargeId: created.body.id,
            amount: 1970,
        });

        const res = await callback({
            eventId: `EV-${randomUUID()}`,
            type: "payment.approved",
            chargeId: created.body.id,
            amount: 1970,
        });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ applied: false, status: "PAGO" });
        const changes = await db.prisma.timelineEvent.count({
            where: { entityId: created.body.id, type: "charge.status_changed" },
        });
        expect(changes).toBe(1);
        expect(await db.prisma.providerCallback.count({ where: { chargeId: created.body.id } })).toBe(2);
    });

    it("should close AGUARDANDO_RESPOSTA as PAGO through a provider check", async () => {
        provider.setRegisterResult({ kind: "unavailable", reason: "timeout of 2000ms" });
        const created = await postCharge(pixPayload());
        provider.setLookup("approved");

        const res = await check(created.body.id);

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            providerStatus: "approved",
            changed: true,
            charge: { status: "PAGO" },
        });
    });

    it("should close AGUARDANDO_RESPOSTA as FALHOU when the provider has no record", async () => {
        provider.setRegisterResult({ kind: "unavailable", reason: "connection refused" });
        const created = await postCharge(pixPayload());
        provider.setLookup("unknown");

        const res = await check(created.body.id);

        expect(res.body).toMatchObject({ providerStatus: "unknown", changed: true, charge: { status: "FALHOU" } });
    });

    it("should keep a pending charge untouched when the provider still has no answer", async () => {
        const created = await postCharge(pixPayload());
        provider.setLookup("pending");

        const res = await check(created.body.id);

        expect(res.body).toMatchObject({
            providerStatus: "pending",
            changed: false,
            charge: { status: "PENDENTE" },
        });
        expect(provider.getCalls.at(-1)).toBe(created.body.id);
        // Evidência da consulta para a tela de suporte (LOW do review).
        expect(await eventTypes(created.body.id)).toContain("charge.provider_pending");
    });

    it("should close a rejected provider answer as RECUSADO through check", async () => {
        provider.setRegisterResult({ kind: "unavailable", reason: "timeout" });
        const created = await postCharge(cardPayload());
        provider.setLookup("rejected");

        const res = await check(created.body.id);

        expect(res.body).toMatchObject({
            providerStatus: "rejected",
            changed: true,
            charge: { status: "RECUSADO" },
        });
        const charge = await db.prisma.charge.findUniqueOrThrow({ where: { id: created.body.id } });
        expect(charge.failureReason).toBe("consulta ao provedor: recusado");
    });

    it("should apply a rejection callback as RECUSADO", async () => {
        const created = await postCharge(pixPayload());

        const res = await callback({
            eventId: `EV-${randomUUID()}`,
            type: "payment.rejected",
            chargeId: created.body.id,
            amount: 1970,
        });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ applied: true, status: "RECUSADO" });
        const charge = await db.prisma.charge.findUniqueOrThrow({ where: { id: created.body.id } });
        expect(charge.status).toBe("RECUSADO");
        expect(charge.paidAt).toBeNull();
    });

    it("should keep the status and record evidence when the provider is unreachable on check", async () => {
        provider.setRegisterResult({ kind: "unavailable", reason: "connection refused" });
        const created = await postCharge(pixPayload());
        provider.setLookup("unreachable");

        const res = await check(created.body.id);

        // Transporte caiu = "não sei": nunca FALHOU por aqui (E2Q2).
        expect(res.body).toMatchObject({
            providerStatus: "unreachable",
            changed: false,
            charge: { status: "AGUARDANDO_RESPOSTA" },
        });
        expect(await eventTypes(created.body.id)).toContain("charge.provider_unreachable");
    });

    it("should only record evidence when an unknown lookup hits a pending charge", async () => {
        const created = await postCharge(pixPayload());
        provider.setLookup("unknown");

        const res = await check(created.body.id);

        expect(res.body).toMatchObject({
            providerStatus: "unknown",
            changed: false,
            charge: { status: "PENDENTE" },
        });
        expect(await eventTypes(created.body.id)).toContain("charge.provider_unknown");
    });

    it("should expire a past-due pix during check before consulting the provider", async () => {
        process.env.PIX_EXPIRES_MINUTES = "0";
        const created = await postCharge(pixPayload());
        provider.setLookup("pending");

        const res = await check(created.body.id);

        expect(res.body.charge.status).toBe("EXPIRADO");
        expect(await eventTypes(created.body.id)).toContain("charge.status_changed");
    });

    it("should ignore an empty PIX_EXPIRES_MINUTES instead of expiring every pix", async () => {
        process.env.PIX_EXPIRES_MINUTES = "";
        const created = await postCharge(pixPayload());

        const get = await request(app).get(`/charges/${created.body.id}`).set("X-Producer-Slug", "loja-ana");

        expect(get.body.status).toBe("PENDENTE");
        expect(get.body.expiresAt).not.toBeNull();
    });

    it("should treat a negative PIX_EXPIRES_MINUTES as the default window", async () => {
        process.env.PIX_EXPIRES_MINUTES = "-5";
        const created = await postCharge(pixPayload());

        const get = await request(app).get(`/charges/${created.body.id}`).set("X-Producer-Slug", "loja-ana");

        expect(get.body.status).toBe("PENDENTE");
        // Default de 30 minutos: vence bem depois de agora.
        expect(Date.parse(get.body.expiresAt) - Date.now()).toBeGreaterThan(29 * 60_000);
    });

    it("should serve exactly one charge when two requests race with the same key", async () => {
        const key = randomUUID();
        const [first, second] = await Promise.all([postCharge(cardPayload(), key), postCharge(cardPayload(), key)]);

        const statuses = [first.status, second.status].sort((a, b) => a - b);
        expect(statuses).toEqual([200, 201]);
        expect(first.body.id).toBe(second.body.id);
        const producer = await db.prisma.producer.findUniqueOrThrow({ where: { slug: "loja-ana" } });
        const storedKey = effectiveIdempotencyKey(producer.id, "charge", key);
        expect(await db.prisma.charge.count({ where: { idempotencyKey: storedKey } })).toBe(1);
    });

    it("should respond 404 on check when the producer header is missing or foreign", async () => {
        const created = await postCharge(pixPayload());
        await seedTestProducer(db.prisma, "duda-infoprodutos");

        const noSlug = await request(app).post(`/charges/${created.body.id}/check`);
        const otherProducer = await check(created.body.id, "duda-infoprodutos");

        expect(noSlug.status).toBe(404);
        expect(noSlug.body.error.code).toBe("producer_not_found");
        expect(otherProducer.status).toBe(404);
        expect(otherProducer.body.error.code).toBe("charge_not_found");
    });
});
