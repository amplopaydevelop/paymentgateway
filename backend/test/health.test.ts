import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";

describe("gateway", () => {
    const app = createApp();

    it("should respond 200 with service identity when GET /health", async () => {
        const res = await request(app).get("/health");

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ status: "ok", service: "gateway" });
    });

    it("should respond 404 JSON when route is unknown", async () => {
        const res = await request(app).get("/rota-que-nao-existe");

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: { code: "not_found", message: "rota não encontrada" } });
    });
});
