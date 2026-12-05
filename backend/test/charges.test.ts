import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
    canTransition,
    isChargeStatus,
    originsFor,
    CHARGE_STATUSES,
    type ChargeStatus,
} from "../src/domain/charge-states.js";
import { buildPixCode, crc16 } from "../src/domain/pix-code.js";
import { createTestDb, seedTestProducer, type TestDb } from "./helpers/test-db.js";
import { fakeProvider } from "./helpers/fake-provider.js";
import { effectiveIdempotencyKey, hashChargeRequest } from "../src/modules/charges/charges.service.js";

const validPayload = () => ({
    amount: 1970,
    method: "pix",
    buyerName: "Comprador Fictício",
    buyerEmail: "comprador@example.com",
});

describe("POST /charges", () => {
    let db: TestDb;
    let app: ReturnType<typeof createApp>;

    beforeAll(() => {
        db = createTestDb();
        app = createApp(db.prisma, { provider: fakeProvider() });
        return seedTestProducer(db.prisma);
    });

    afterAll(() => db.dispose());

    const post = (payload: unknown, options?: { key?: string | null; slug?: string | null }) => {
        const req = request(app).post("/charges");
        if (options?.key !== null) {
            req.set("Idempotency-Key", options?.key ?? randomUUID());
        }
        if (options?.slug !== null) {
            req.set("X-Producer-Slug", options?.slug ?? "loja-ana");
        }
        return req.send(payload as object);
    };

    it("should create a pix charge as PENDENTE with cents amount and pix code", async () => {
        const res = await post(validPayload());

        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({
            status: "PENDENTE",
            amount: 1970,
            method: "pix",
            pixCode: expect.stringContaining("000201"),
            // Registro confirmado no provedor: a referência é o próprio id.
            providerRef: res.body.id,
        });
        expect(res.body.buyer).toEqual({ name: "Comprador Fictício", email: "comprador@example.com" });
        expect(res.body.expiresAt).not.toBeNull();
    });

    it("should create a card charge without pix code or expiry", async () => {
        const res = await post({ ...validPayload(), method: "card" });

        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ status: "PENDENTE", method: "card", pixCode: null, expiresAt: null });
    });

    it("should respond 400 with field details when payload is invalid", async () => {
        const res = await post({ amount: -5, method: "boleto", buyerName: "", buyerEmail: "sem-arroba" });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("validation_error");
        expect(res.body.error.details.map((detail: { field: string }) => detail.field)).toEqual([
            "amount",
            "method",
            "buyerName",
            "buyerEmail",
        ]);
    });

    it("should respond 400 when Idempotency-Key is missing", async () => {
        const res = await post(validPayload(), { key: null });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("idempotency_key_required");
    });

    it("should respond 404 when producer slug is unknown", async () => {
        const res = await post(validPayload(), { slug: "produtor-que-nao-existe" });

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("producer_not_found");
    });

    it("should return the same charge with 200 when key and payload repeat", async () => {
        const key = randomUUID();
        const first = await post(validPayload(), { key });
        const second = await post(validPayload(), { key });

        expect(first.status).toBe(201);
        expect(second.status).toBe(200);
        expect(second.body.id).toBe(first.body.id);
        const count = await db.prisma.charge.count({ where: { idempotencyKey: { contains: key } } });
        expect(count).toBe(1);
    });

    it("should respond 409 when key repeats with a different payload", async () => {
        const key = randomUUID();
        await post(validPayload(), { key });
        const res = await post({ ...validPayload(), amount: 9900 }, { key });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("idempotency_conflict");
    });

    it("should respond 409 with retry-after when the original request is still in progress", async () => {
        const key = randomUUID();
        const payload = validPayload();
        const producer = await db.prisma.producer.findUniqueOrThrow({ where: { slug: "loja-ana" } });
        // Simula o registro preso (resposta vazia): a rota pede retry em vez de duplicar.
        await db.prisma.idempotencyRecord.create({
            data: {
                key: effectiveIdempotencyKey(producer.id, "charge", key),
                requestHash: hashChargeRequest(payload),
                entityType: "charge",
                entityId: "ch_presa",
                responseBody: "",
                responseStatus: 0,
            },
        });

        const res = await post(payload, { key });

        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("request_in_progress");
        expect(res.headers["retry-after"]).toBe("1");
    });

    it("should not replay another producer's charge when the raw key repeats", async () => {
        const key = randomUUID();
        await db.prisma.producer.create({
            data: {
                slug: "rafa-cursos",
                name: "Rafa Cursos",
                webhookUrl: "https://rafa.example/hook",
                webhookSecret: "whsec_rafa_ficticio",
                feePercentBps: 499,
                feeFixedCents: 39,
            },
        });

        const first = await post(validPayload(), { key, slug: "loja-ana" });
        const second = await post(validPayload(), { key, slug: "rafa-cursos" });

        expect(first.status).toBe(201);
        expect(second.status).toBe(201);
        expect(second.body.id).not.toBe(first.body.id);
        const count = await db.prisma.charge.count({ where: { idempotencyKey: { contains: key } } });
        expect(count).toBe(2);
    });

    it("should respond 400 when amount exceeds the safe business ceiling", async () => {
        const res = await post({ ...validPayload(), amount: 10_000_000_000_000_000 });

        expect(res.status).toBe(400);
        expect(res.body.error.details.map((detail: { field: string }) => detail.field)).toContain("amount");
    });

    it("should respond 400 with a specific code when Idempotency-Key is too long", async () => {
        const res = await post(validPayload(), { key: "k".repeat(256) });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("idempotency_key_invalid");
    });

    it("should respond 413 when the body exceeds the size limit", async () => {
        const big = JSON.stringify({ ...validPayload(), padding: "x".repeat(200_000) });
        const res = await request(app)
            .post("/charges")
            .set("Idempotency-Key", randomUUID())
            .set("X-Producer-Slug", "loja-ana")
            .set("Content-Type", "application/json")
            .send(big);

        expect(res.status).toBe(413);
        expect(res.body.error.code).toBe("payload_too_large");
    });

    it("should respond 400 when the body is not JSON", async () => {
        const res = await request(app)
            .post("/charges")
            .set("Idempotency-Key", randomUUID())
            .set("X-Producer-Slug", "loja-ana")
            .set("Content-Type", "text/plain")
            .send("amount=1970");

        expect(res.status).toBe(400);
        expect(res.body.error.details[0].field).toBe("body");
    });

    it("should record a charge.created timeline event", async () => {
        const res = await post(validPayload());

        const events = await db.prisma.timelineEvent.findMany({
            where: { entityType: "charge", entityId: res.body.id },
        });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "charge.created" });
    });

    it("should respond 400 when body is not valid JSON", async () => {
        const res = await request(app)
            .post("/charges")
            .set("Idempotency-Key", randomUUID())
            .set("X-Producer-Slug", "loja-ana")
            .set("Content-Type", "application/json")
            .send('{"amount": ');

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("invalid_json");
    });
});

describe("GET /charges/:id", () => {
    let db: TestDb;
    let app: ReturnType<typeof createApp>;

    beforeAll(() => {
        db = createTestDb();
        app = createApp(db.prisma, { provider: fakeProvider() });
        return seedTestProducer(db.prisma);
    });

    afterAll(() => db.dispose());

    it("should return the charge created by POST", async () => {
        const created = await request(app)
            .post("/charges")
            .set("Idempotency-Key", randomUUID())
            .set("X-Producer-Slug", "loja-ana")
            .send({ ...validPayload(), amount: 5000, method: "card" });

        const res = await request(app).get(`/charges/${created.body.id}`).set("X-Producer-Slug", "loja-ana");

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ id: created.body.id, amount: 5000, method: "card", status: "PENDENTE" });
    });

    it("should respond 404 for an unknown id", async () => {
        const res = await request(app).get("/charges/ch_que_nao_existe").set("X-Producer-Slug", "loja-ana");

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("charge_not_found");
    });

    it("should respond 404 for another producer's charge (no PII leak)", async () => {
        const created = await request(app)
            .post("/charges")
            .set("Idempotency-Key", randomUUID())
            .set("X-Producer-Slug", "loja-ana")
            .send(validPayload());
        await db.prisma.producer.create({
            data: {
                slug: "duda-infoprodutos",
                name: "Duda Infoprodutos",
                webhookUrl: "http://duda.example/webhook",
                webhookSecret: "whsec_duda_ficticio",
                feePercentBps: 479,
                feeFixedCents: 0,
            },
        });

        const res = await request(app).get(`/charges/${created.body.id}`).set("X-Producer-Slug", "duda-infoprodutos");

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("charge_not_found");
    });

    it("should respond 404 when the producer header is missing", async () => {
        const res = await request(app).get("/charges/ch_qualquer");

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("producer_not_found");
    });
});

describe("charge state transitions (ESPECIFICACAO E1Q2)", () => {
    it("should allow PENDENTE to move to every other status", () => {
        const others: ChargeStatus[] = ["AGUARDANDO_RESPOSTA", "PAGO", "RECUSADO", "FALHOU", "EXPIRADO"];
        for (const status of others) {
            expect(canTransition("PENDENTE", status)).toBe(true);
        }
    });

    it("should never move PAGO or RECUSADO back to PENDENTE or swap between them", () => {
        expect(canTransition("PAGO", "PENDENTE")).toBe(false);
        expect(canTransition("RECUSADO", "PENDENTE")).toBe(false);
        expect(canTransition("RECUSADO", "PAGO")).toBe(false);
        expect(canTransition("PAGO", "RECUSADO")).toBe(false);
    });

    it("should allow EXPIRADO to PAGO for a late confirmation (Caso A)", () => {
        expect(canTransition("EXPIRADO", "PAGO")).toBe(true);
        expect(canTransition("EXPIRADO", "PENDENTE")).toBe(false);
    });

    it("should close AGUARDANDO_RESPOSTA only through a provider answer", () => {
        expect(canTransition("AGUARDANDO_RESPOSTA", "PAGO")).toBe(true);
        expect(canTransition("AGUARDANDO_RESPOSTA", "RECUSADO")).toBe(true);
        expect(canTransition("AGUARDANDO_RESPOSTA", "FALHOU")).toBe(true);
        expect(canTransition("AGUARDANDO_RESPOSTA", "PENDENTE")).toBe(false);
        // EXPIRADO não é desfecho daqui (só PENDENTE expira; a spec lista os três acima).
        expect(canTransition("AGUARDANDO_RESPOSTA", "EXPIRADO")).toBe(false);
    });

    it("should reject unknown status strings", () => {
        expect(isChargeStatus("PAGO")).toBe(true);
        expect(isChargeStatus("PROCESSANDO")).toBe(false);
        expect(isChargeStatus(42)).toBe(false);
    });

    it("should list as origins exactly the statuses that can reach each target (CAS guard)", () => {
        for (const to of CHARGE_STATUSES) {
            const origins = originsFor(to);
            for (const from of CHARGE_STATUSES) {
                expect(origins.includes(from)).toBe(canTransition(from, to));
            }
        }
    });
});

describe("pix code (ESPECIFICACAO E1Q1)", () => {
    it("should build a deterministic EMV string with a 4-hex CRC", () => {
        const code = buildPixCode("ch_abc", 1970);

        expect(code).toBe(buildPixCode("ch_abc", 1970));
        expect(code.startsWith("000201")).toBe(true);
        expect(code).toContain("540519.70"); // valor em decimal (TLV 54, 5 dígitos
        expect(code.slice(-4)).toMatch(/^[0-9A-F]{4}$/);
        expect(code.slice(-4)).toBe(crc16(code.slice(0, -4)));
    });

    it("should match the CRC16-CCITT-FALSE reference vector", () => {
        expect(crc16("123456789")).toBe("29B1");
    });

    it("should change when the amount changes", () => {
        expect(buildPixCode("ch_abc", 1970)).not.toBe(buildPixCode("ch_abc", 1971));
    });
});
