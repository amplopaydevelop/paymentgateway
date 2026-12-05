import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { resetStore } from "../src/store.js";

describe("provider fake — withdrawals", () => {
    const app = createApp({ hangMs: 30 });

    beforeEach(() => resetStore());

    const payload = (idempotencyKey = "wd-key-1", amount = 5000) => ({ idempotencyKey, amount });

    it("should register a withdrawal and expose it for consultation", async () => {
        const created = await request(app).post("/withdrawals").send(payload());
        const fetched = await request(app).get("/withdrawals/wd-key-1");
        const list = await request(app).get("/withdrawals");

        expect(created.status).toBe(201);
        expect(created.body).toEqual({ idempotencyKey: "wd-key-1", status: "concluded", amount: 5000 });
        expect(fetched.body).toEqual({ idempotencyKey: "wd-key-1", status: "concluded", amount: 5000 });
        expect(list.body.withdrawals).toHaveLength(1);
    });

    it("should conclude in the default approve mode", async () => {
        const res = await request(app).post("/withdrawals").send(payload());

        expect(res.status).toBe(201);
        expect(res.body.status).toBe("concluded");
    });

    it("should reject when the behavior mode is reject", async () => {
        await request(app).post("/control").send({ mode: "reject" });

        const res = await request(app).post("/withdrawals").send(payload());

        expect(res.body.status).toBe("rejected");
    });

    it("should hide the answer in timeout mode but keep processing", async () => {
        await request(app).post("/control").send({ mode: "timeout" });

        const res = await request(app).post("/withdrawals").send(payload());

        // A resposta nunca chega (é o caso B), mas o registro existe.
        expect(res.status).toBe(200);
        const fetched = await request(app).get("/withdrawals/wd-key-1");
        expect(fetched.body.status).toBe("processing");
    });

    it("should answer 500 when the behavior mode is error500", async () => {
        await request(app).post("/control").send({ mode: "error500" });

        const res = await request(app).post("/withdrawals").send(payload());

        expect(res.status).toBe(500);
    });

    it("should deduplicate by idempotency key on re-registration", async () => {
        const first = await request(app).post("/withdrawals").send(payload());
        const second = await request(app).post("/withdrawals").send(payload());

        // Replay devolve o mesmo corpo (200) sem reexecutar.
        expect(first.status).toBe(201);
        expect(second.status).toBe(200);
        expect(second.body).toEqual(first.body);
        const list = await request(app).get("/withdrawals");
        expect(list.body.withdrawals).toHaveLength(1);
    });

    it("should reject an invalid withdrawal payload", async () => {
        const noKey = await request(app).post("/withdrawals").send({ amount: 100 });
        const badAmount = await request(app).post("/withdrawals").send(payload("k", -1));
        const floatAmount = await request(app).post("/withdrawals").send(payload("k2", 10.5));

        expect(noKey.status).toBe(400);
        expect(badAmount.status).toBe(400);
        expect(floatAmount.status).toBe(400);
    });

    it("should respond 404 on an unknown withdrawal", async () => {
        const res = await request(app).get("/withdrawals/desconhecida");

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("withdrawal_not_found");
    });

    it("should keep an already decided withdrawal on re-registration", async () => {
        await request(app).post("/withdrawals").send(payload());
        await request(app).post("/withdrawals/wd-key-1/decide").send({ status: "rejected" });

        const again = await request(app).post("/withdrawals").send(payload());

        expect(again.body.status).toBe("rejected");
    });

    it("should decide a pending withdrawal", async () => {
        await request(app).post("/control").send({ mode: "error500" });
        await request(app).post("/withdrawals").send(payload());

        const res = await request(app).post("/withdrawals/wd-key-1/decide").send({ status: "concluded" });

        expect(res.status).toBe(200);
        expect(res.body.status).toBe("concluded");
        const fetched = await request(app).get("/withdrawals/wd-key-1");
        expect(fetched.body.status).toBe("concluded");
    });

    it("should respond 400/404 on bad decide requests", async () => {
        await request(app).post("/withdrawals").send(payload());

        const badStatus = await request(app).post("/withdrawals/wd-key-1/decide").send({ status: "qualquer" });
        const missing = await request(app).post("/withdrawals/wd-nao-existe/decide").send({ status: "concluded" });

        expect(badStatus.status).toBe(400);
        expect(missing.status).toBe(404);
    });
});
