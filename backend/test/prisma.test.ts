import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createPrisma } from "../src/db.js";

const backendRoot = path.resolve(import.meta.dirname, "..");
const dbFile = path.join(os.tmpdir(), `amplopaysim-test-${process.pid}-${Date.now()}.db`);
const dbUrl = `file:${dbFile}`;

describe("schema constraints", () => {
    let prisma: PrismaClient;

    beforeAll(() => {
        execSync(`npx prisma db push --url "${dbUrl}"`, {
            cwd: backendRoot,
            env: { ...process.env, DATABASE_URL: dbUrl },
            stdio: "pipe",
        });
        prisma = createPrisma(dbUrl);
    });

    afterAll(async () => {
        await prisma.$disconnect();
        fs.rmSync(dbFile, { force: true });
    });

    async function createProducer() {
        return prisma.producer.create({
            data: {
                slug: `prod-${randomUUID()}`,
                name: "Produtor Teste",
                webhookUrl: "https://teste.example/hook",
                webhookSecret: "whsec_teste_ficticio",
                feePercentBps: 479,
                feeFixedCents: 39,
            },
        });
    }

    const chargeData = (producerId: string, idempotencyKey: string) => ({
        producerId,
        amountCents: 19700,
        method: "pix",
        buyerName: "Comprador Fictício",
        buyerEmail: "comprador@example.com",
        requestHash: "hash-do-payload",
        idempotencyKey,
    });

    it("should default a new charge to PENDENTE with amount in cents", async () => {
        const producer = await createProducer();

        const charge = await prisma.charge.create({ data: chargeData(producer.id, "k-default") });

        expect(charge.status).toBe("PENDENTE");
        expect(charge.amountCents).toBe(19700);
    });

    it("should reject a second charge with the same idempotency key", async () => {
        const producer = await createProducer();
        await prisma.charge.create({ data: chargeData(producer.id, "k-dup") });

        await expect(prisma.charge.create({ data: chargeData(producer.id, "k-dup") })).rejects.toMatchObject({
            code: "P2002",
        });
    });

    it("should reject a second idempotency record with the same key", async () => {
        const record = {
            requestHash: "hash",
            entityType: "charge",
            entityId: "ch_1",
            responseBody: "{}",
            responseStatus: 200,
        };
        await prisma.idempotencyRecord.create({ data: { key: "ik-1", ...record } });

        await expect(prisma.idempotencyRecord.create({ data: { key: "ik-1", ...record } })).rejects.toMatchObject({
            code: "P2002",
        });
    });

    it("should reject a second provider callback with the same event id (dedup)", async () => {
        const payload = JSON.stringify({ type: "payment.approved", amount: 19700 });
        await prisma.providerCallback.create({
            data: { eventId: "prov-evt-1", type: "payment.approved", payload },
        });

        await expect(
            prisma.providerCallback.create({
                data: { eventId: "prov-evt-1", type: "payment.approved", payload },
            })
        ).rejects.toMatchObject({ code: "P2002" });
    });

    it("should reject a second webhook delivery with the same event id", async () => {
        const producer = await createProducer();
        const data = {
            producerId: producer.id,
            eventId: "EV-3001",
            type: "payment.approved",
            payload: JSON.stringify({ eventId: "EV-3001" }),
        };
        await prisma.webhookDelivery.create({ data });

        await expect(prisma.webhookDelivery.create({ data })).rejects.toMatchObject({ code: "P2002" });
    });

    it("should reject a duplicate attempt number for the same delivery", async () => {
        const producer = await createProducer();
        const delivery = await prisma.webhookDelivery.create({
            data: {
                producerId: producer.id,
                eventId: `EV-${randomUUID()}`,
                type: "payment.approved",
                payload: "{}",
            },
        });
        const data = { deliveryId: delivery.id, attemptNumber: 1, outcome: "success", httpStatus: 200 };
        await prisma.webhookAttempt.create({ data });

        await expect(prisma.webhookAttempt.create({ data })).rejects.toMatchObject({ code: "P2002" });
    });

    it("should reject a second withdrawal with the same idempotency key", async () => {
        const producer = await createProducer();
        const data = {
            producerId: producer.id,
            amountCents: 48000,
            requestHash: "hash",
            idempotencyKey: "w-dup",
        };
        await prisma.withdrawal.create({ data });

        await expect(prisma.withdrawal.create({ data })).rejects.toMatchObject({ code: "P2002" });
    });

    it("should sum ledger entries per producer (ledger é somável; imutabilidade é garantida pela camada de serviço)", async () => {
        const producer = await createProducer();
        await prisma.ledgerEntry.createMany({
            data: [
                { producerId: producer.id, type: "CREDIT", amountCents: 18717, description: "venda" },
                { producerId: producer.id, type: "RESERVE", amountCents: 48000, description: "saque" },
            ],
        });

        const entries = await prisma.ledgerEntry.findMany({ where: { producerId: producer.id } });
        const available = entries.reduce(
            (sum, entry) => sum + (entry.type === "CREDIT" ? entry.amountCents : -entry.amountCents),
            0
        );

        expect(entries).toHaveLength(2);
        expect(available).toBe(18717 - 48000);
    });
});
