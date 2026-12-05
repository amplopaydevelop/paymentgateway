import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";

describe("webhook receiver", () => {
    const app = createApp();

    it("should respond 200 with service identity when GET /health", async () => {
        const res = await request(app).get("/health");

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ status: "ok", service: "webhook-receiver" });
    });

    it("should respond with the receiver page HTML when GET /", async () => {
        const res = await request(app).get("/");

        expect(res.status).toBe(200);
        expect(res.text).toContain("Receptor do produtor");
    });

    it("should respond 404 JSON when route is unknown", async () => {
        const res = await request(app).get("/rota-que-nao-existe");

        expect(res.status).toBe(404);
        expect(res.body.error).toMatchObject({ code: "not_found" });
    });
});
