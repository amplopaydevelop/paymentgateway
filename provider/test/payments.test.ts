import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp, type ProviderEvent } from "../src/app.js";
import { resetStore } from "../src/store.js";

describe("provider fake — Etapa 2", () => {
    let notified: ProviderEvent[] = [];
    const app = createApp({
        notify: async (event) => {
            notified.push(event);
            return true;
        },
        hangMs: 30,
    });

    beforeEach(() => {
        resetStore();
        notified = [];
    });

    const registration = (method: "pix" | "card", chargeId = `ch_${randomBytes(16).toString("hex")}`) => ({
        chargeId,
        amount: 1970,
        method,
    });

    const setMode = (mode: string, delayMs = 10) => request(app).post("/control").send({ mode, delayMs });

    it("should register a pix as pending and expose it for consultation", async () => {
        const reg = registration("pix");

        const created = await request(app).post("/payments").send(reg);
        const fetched = await request(app).get(`/payments/${reg.chargeId}`);
        const list = await request(app).get("/payments");

        expect(created.status).toBe(201);
        expect(created.body).toEqual({ chargeId: reg.chargeId, status: "pending" });
        expect(fetched.body).toEqual({ chargeId: reg.chargeId, status: "pending", amount: 1970 });
        expect(list.body.payments).toHaveLength(1);
    });

    it("should approve a card synchronously in the default mode", async () => {
        const reg = registration("card");

        const res = await request(app).post("/payments").send(reg);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ chargeId: reg.chargeId, status: "approved" });
    });

    it("should reject a card when the behavior mode is reject", async () => {
        await setMode("reject");
        const reg = registration("card");

        const res = await request(app).post("/payments").send(reg);

        expect(res.body.status).toBe("rejected");
    });

    it("should answer 500 when the behavior mode is error500", async () => {
        await setMode("error500");

        const res = await request(app).post("/payments").send(registration("card"));

        expect(res.status).toBe(500);
        expect(res.body.error.code).toBe("provider_error");
    });

    it("should delay the answer when the behavior mode is delay", async () => {
        await setMode("delay", 20);

        const res = await request(app).post("/payments").send(registration("card"));

        expect(res.status).toBe(200);
        expect(res.body.status).toBe("approved");
    });

    it("should hide the answer in timeout mode but keep the payment approved", async () => {
        await setMode("timeout");
        const reg = registration("card");

        const res = await request(app).post("/payments").send(reg);
        const fetched = await request(app).get(`/payments/${reg.chargeId}`);

        // O gateway desiste antes (timeout dele), mas o provedor efetivou.
        expect(res.body.status).toBe("approved");
        expect(fetched.body.status).toBe("approved");
    });

    it("should respond 400 on an invalid behavior mode and expose the current one", async () => {
        const invalid = await setMode("explode");

        expect(invalid.status).toBe(400);
        expect(invalid.body.error.code).toBe("invalid_mode");

        await setMode("reject");
        const current = await request(app).get("/control");
        expect(current.body.behavior.mode).toBe("reject");
    });

    it("should respond 400 on an invalid registration", async () => {
        const res = await request(app).post("/payments").send({ chargeId: "ch_x", amount: 19.7, method: "pix" });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("invalid_registration");
    });

    it("should reject a chargeId outside the gateway format (panel XSS guard)", async () => {
        const payload = { chargeId: "<img src=x onerror=alert(1)>", amount: 1, method: "pix" };

        const res = await request(app).post("/payments").send(payload);

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("invalid_registration");
        const list = await request(app).get("/payments");
        expect(list.body.payments).toHaveLength(0);
    });

    it("should notify the gateway with a unique event id when paying a pix", async () => {
        const reg = registration("pix");
        await request(app).post("/payments").send(reg);

        const res = await request(app).post(`/payments/${reg.chargeId}/pay`).send({});

        expect(res.body).toEqual({ chargeId: reg.chargeId, status: "approved", notified: true });
        expect(notified).toHaveLength(1);
        expect(notified[0]).toMatchObject({ type: "payment.approved", chargeId: reg.chargeId, amount: 1970 });
        expect(notified[0]?.eventId).toMatch(/^EV-/);
    });

    it("should decide a pending payment and notify the outcome", async () => {
        const reg = registration("pix");
        await request(app).post("/payments").send(reg);

        const rejected = await request(app).post(`/payments/${reg.chargeId}/decide`).send({ status: "rejected" });

        expect(rejected.body).toEqual({ chargeId: reg.chargeId, status: "rejected", notified: true });
        expect(notified[0]).toMatchObject({ type: "payment.rejected" });
    });

    it("should respond 400/404 on bad decide requests", async () => {
        const badStatus = await request(app).post("/payments/ch_x/decide").send({ status: "maybe" });
        const unknown = await request(app).post("/payments/ch_que_nao_existe/decide").send({ status: "approved" });

        expect(badStatus.status).toBe(400);
        expect(badStatus.body.error.code).toBe("invalid_status");
        expect(unknown.status).toBe(404);
        expect(unknown.body.error.code).toBe("payment_not_found");
    });

    it("should keep an already decided payment on re-registration", async () => {
        const reg = registration("pix");
        await request(app).post("/payments").send(reg);
        await request(app).post(`/payments/${reg.chargeId}/pay`).send({});

        const again = await request(app).post("/payments").send(reg);

        expect(again.body.status).toBe("approved");
    });
});
