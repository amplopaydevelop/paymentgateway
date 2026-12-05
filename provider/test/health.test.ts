import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";

describe("provider", () => {
    const app = createApp();

    it("should respond 200 with service identity when GET /health", async () => {
        const res = await request(app).get("/health");

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ status: "ok", service: "provider-fake" });
    });

    it("should respond with the control panel HTML when GET /", async () => {
        const res = await request(app).get("/");

        expect(res.status).toBe(200);
        expect(res.text).toContain("Provedor falso");
    });

    it("should respond 404 JSON when route is unknown", async () => {
        const res = await request(app).get("/rota-que-nao-existe");

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: { code: "not_found", message: "rota não encontrada" } });
    });
});
