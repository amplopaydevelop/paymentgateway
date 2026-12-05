import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app.js";
import { saleFee, saleNet } from "../src/modules/withdrawals/ledger.js";
import {
    canWithdrawalTransition,
    isWithdrawalStatus,
    withdrawalOriginsFor,
    WITHDRAWAL_STATUSES,
} from "../src/domain/withdrawal-states.js";
import { createTestDb, seedTestProducer, type TestDb } from "./helpers/test-db.js";
import { fakeProvider, type FakeProvider } from "./helpers/fake-provider.js";

describe("withdrawals and balance", () => {
    let db: TestDb;
    let app: ReturnType<typeof createApp>;
    let provider: FakeProvider;

    beforeAll(() => {
        db = createTestDb();
        provider = fakeProvider();
        app = createApp(db.prisma, { provider });
        return seedTestProducer(db.prisma);
    });

    afterAll(() => db.dispose());

    // O fake é compartilhado pelo arquivo: cada teste programa o que precisa
    // e o reset raiz impede vazamento para o próximo (roda antes dos
    // beforeEach dos sub-describes).
    beforeEach(() => {
        provider.setRegisterResult({ kind: "pending" });
        provider.setLookup("pending");
        provider.setWithdrawalRegisterResult({ kind: "pending" });
        provider.setWithdrawalLookup("pending");
    });

    const postWithdrawal = (amountCents: number, options?: { key?: string; slug?: string }) =>
        request(app)
            .post("/withdrawals")
            .set("Idempotency-Key", options?.key ?? randomUUID())
            .set("X-Producer-Slug", options?.slug ?? "loja-ana")
            .send({ amountCents });

    /** Cria uma cobrança e a aprova via callback — credita o líquido no ledger. */
    async function createPaidCharge(amountCents: number): Promise<string> {
        const created = await request(app)
            .post("/charges")
            .set("Idempotency-Key", randomUUID())
            .set("X-Producer-Slug", "loja-ana")
            .send({ amount: amountCents, method: "pix", buyerName: "Comprador", buyerEmail: "c@example.com" });
        const callback = await request(app)
            .post("/provider-callbacks")
            .send({
                eventId: `EV-${randomUUID()}`,
                type: "payment.approved",
                chargeId: created.body.id,
                amount: amountCents,
            });
        expect(callback.body).toEqual({ applied: true, status: "PAGO" });
        return created.body.id as string;
    }

    const balance = () => request(app).get("/balance").set("X-Producer-Slug", "loja-ana");

    describe("ledger math", () => {
        it("should compute 4,79% + R$ 0,39 fee and net as the spec example", () => {
            // ESPECIFICACAO E4Q2: 19700 → 944 + 39 = 983 de taxa, 18717 líquido.
            expect(saleFee(19700)).toBe(983);
            expect(saleNet(19700)).toBe(18717);
        });

        it("should keep money as integers (no floats)", () => {
            expect(Number.isInteger(saleFee(19700))).toBe(true);
            expect(Number.isInteger(saleNet(1))).toBe(true);
        });
    });

    describe("withdrawal state graph", () => {
        it("should accept only the transitions from the spec graph", () => {
            expect(canWithdrawalTransition("PROCESSANDO", "AGUARDANDO_RESPOSTA")).toBe(true);
            expect(canWithdrawalTransition("AGUARDANDO_RESPOSTA", "CONCLUÍDO")).toBe(true);
            expect(canWithdrawalTransition("AGUARDANDO_RESPOSTA", "FALHOU")).toBe(true);
            // Desfechos finais não voltam nem trocam entre si.
            expect(canWithdrawalTransition("CONCLUÍDO", "RECUSADO")).toBe(false);
            expect(canWithdrawalTransition("FALHOU", "CONCLUÍDO")).toBe(false);
            expect(canWithdrawalTransition("RECUSADO", "AGUARDANDO_RESPOSTA")).toBe(false);
        });

        it("should expose every status and the CAS origins", () => {
            for (const status of WITHDRAWAL_STATUSES) {
                expect(isWithdrawalStatus(status)).toBe(true);
            }
            expect(isWithdrawalStatus("QUALQUER")).toBe(false);
            expect(withdrawalOriginsFor("CONCLUÍDO")).toContain("AGUARDANDO_RESPOSTA");
            expect(withdrawalOriginsFor("CONCLUÍDO")).not.toContain("CONCLUÍDO");
        });
    });

    describe("GET /balance", () => {
        it("should answer 404 for unknown producer", async () => {
            const res = await request(app).get("/balance").set("X-Producer-Slug", "nao-existe");
            expect(res.status).toBe(404);
        });

        it("should derive totals from ledger entries with the release window", async () => {
            await db.prisma.ledgerEntry.deleteMany({});
            const chargeId = await createPaidCharge(19700);

            const res = await balance();
            expect(res.status).toBe(200);
            // Crédito fresco: entra no total, mas a janela de 2 dias segura o
            // disponível (ESPECIFICACAO E4Q2).
            expect(res.body.totalCents).toBe(18717);
            expect(res.body.availableCents).toBe(0);
            expect(res.body.releaseDays).toBe(2);
            expect(res.body.entries[0]).toMatchObject({ type: "CREDIT", amountCents: 18717, chargeId });
        });

        it("should release credits after the window closes", async () => {
            // Envelhece o lançamento para simular a passagem da janela.
            const entry = await db.prisma.ledgerEntry.findFirstOrThrow({ where: { type: "CREDIT" } });
            await db.prisma.ledgerEntry.update({
                where: { id: entry.id },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });

            const res = await balance();
            expect(res.body.availableCents).toBe(18717);
        });

        it("should credit on the synchronous birth too (card approved at registration)", async () => {
            await db.prisma.ledgerEntry.deleteMany({});
            provider.setRegisterResult({ kind: "decided", status: "approved" });

            const created = await request(app)
                .post("/charges")
                .set("Idempotency-Key", randomUUID())
                .set("X-Producer-Slug", "loja-ana")
                .send({ amount: 10000, method: "card", buyerName: "Nasce Pago", buyerEmail: "np@example.com" });
            expect(created.body.status).toBe("PAGO");

            const res = await balance();
            // 10000 − (479 + 39) = 9482 creditados junto do nascimento.
            expect(res.body.totalCents).toBe(9482);
            expect(res.body.entries).toHaveLength(1);
            expect(res.body.entries[0]).toMatchObject({ type: "CREDIT", amountCents: 9482, chargeId: created.body.id });
        });
    });

    describe("POST /withdrawals", () => {
        beforeEach(async () => {
            await db.prisma.withdrawal.deleteMany({});
            await db.prisma.ledgerEntry.deleteMany({});
            provider.resetCalls();
            provider.setWithdrawalRegisterResult({ kind: "decided", status: "concluded" });
            provider.setWithdrawalLookup("concluded");
        });

        it("should reserve, conclude and debit in one flow", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });

            const res = await postWithdrawal(10000);

            expect(res.status).toBe(201);
            expect(res.body).toMatchObject({ status: "CONCLUÍDO", amountCents: 10000 });
            const after = await balance();
            // Sucesso = REVERSAL + DEBIT: total e disponível caem juntos.
            expect(after.body.totalCents).toBe(8717);
            expect(after.body.availableCents).toBe(8717);
            expect(after.body.reservedCents).toBe(0);
            const types = after.body.entries.map((entry: { type: string }) => entry.type);
            expect(types).toContain("RESERVE");
            expect(types).toContain("REVERSAL");
            expect(types).toContain("DEBIT");
        });

        it("should reject when available balance is lower than the amount", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });

            const res = await postWithdrawal(999999);

            expect(res.status).toBe(422);
            expect(res.body.error.code).toBe("insufficient_balance");
            // Nada foi reservado.
            expect((await balance()).body.reservedCents).toBe(0);
            expect(provider.withdrawalCalls).toHaveLength(0);
        });

        it("should not release fresh credits for withdrawal", async () => {
            await createPaidCharge(19700);

            const res = await postWithdrawal(100);

            expect(res.status).toBe(422);
            expect(res.body.error.code).toBe("insufficient_balance");
        });

        it("should require the Idempotency-Key header", async () => {
            const res = await request(app)
                .post("/withdrawals")
                .set("X-Producer-Slug", "loja-ana")
                .send({ amountCents: 100 });
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("idempotency_key_required");
        });

        it("should reject non-integer or non-positive amounts", async () => {
            const res = await postWithdrawal(10.5);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("validation_error");
        });

        it("should replay the same withdrawal for a repeated key", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            const key = randomUUID();

            const first = await postWithdrawal(5000, { key });
            const second = await postWithdrawal(5000, { key });

            expect(first.status).toBe(201);
            expect(second.status).toBe(200);
            expect(second.body.id).toBe(first.body.id);
            // Um único saque no banco (não duplicou a reserva).
            expect(await db.prisma.withdrawal.count()).toBe(1);
        });

        it("should answer 409 when the key comes back with a different payload", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            const key = randomUUID();
            await postWithdrawal(5000, { key });

            const res = await postWithdrawal(6000, { key });

            expect(res.status).toBe(409);
            expect(res.body.error.code).toBe("idempotency_conflict");
        });

        it("should wait in AGUARDANDO_RESPOSTA when the provider answers is lost (case B)", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            provider.setWithdrawalRegisterResult({ kind: "unavailable", reason: "timeout" });
            provider.setWithdrawalLookup("pending");

            const res = await postWithdrawal(5000);

            expect(res.status).toBe(201);
            expect(res.body.status).toBe("AGUARDANDO_RESPOSTA");
            // Sem desfecho não há débito: a reserva segue congelada.
            const after = await balance();
            expect(after.body.reservedCents).toBe(5000);
            expect(after.body.availableCents).toBe(13717);
            const types = after.body.entries.map((entry: { type: string }) => entry.type);
            expect(types).not.toContain("DEBIT");
        });

        it("should settle via lookup when the response was lost but the provider knows the outcome", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            provider.setWithdrawalRegisterResult({ kind: "unavailable", reason: "timeout" });
            provider.setWithdrawalLookup("concluded");

            const res = await postWithdrawal(5000);

            expect(res.status).toBe(201);
            expect(res.body.status).toBe("CONCLUÍDO");
        });

        it("should refuse the withdrawal when the provider rejects it", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            provider.setWithdrawalRegisterResult({ kind: "decided", status: "rejected" });

            const res = await postWithdrawal(5000);

            expect(res.status).toBe(201);
            expect(res.body.status).toBe("RECUSADO");
            // Recusa devolve a reserva: o saldo volta a ficar inteiro.
            const after = await balance();
            expect(after.body.reservedCents).toBe(0);
            expect(after.body.availableCents).toBe(18717);
        });

        it("should answer 404 for an unknown producer", async () => {
            const res = await postWithdrawal(100, { slug: "nao-existe" });
            expect(res.status).toBe(404);
        });
    });

    describe("POST /withdrawals/:id/check", () => {
        beforeEach(async () => {
            await db.prisma.withdrawal.deleteMany({});
            await db.prisma.ledgerEntry.deleteMany({});
        });

        async function stuckWithdrawal(): Promise<string> {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            provider.setWithdrawalRegisterResult({ kind: "unavailable", reason: "timeout" });
            provider.setWithdrawalLookup("pending");
            const res = await postWithdrawal(5000);
            expect(res.body.status).toBe("AGUARDANDO_RESPOSTA");
            return res.body.id as string;
        }

        it("should close a stuck withdrawal when the provider finally answers", async () => {
            const id = await stuckWithdrawal();
            provider.setWithdrawalLookup("concluded");

            const res = await request(app).post(`/withdrawals/${id}/check`).set("X-Producer-Slug", "loja-ana");

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ settled: true, withdrawal: expect.objectContaining({ status: "CONCLUÍDO" }) });
            const after = await balance();
            expect(after.body.reservedCents).toBe(0);
            expect(after.body.totalCents).toBe(13717);
        });

        it("should keep waiting while the provider still has no answer", async () => {
            const id = await stuckWithdrawal();

            const res = await request(app).post(`/withdrawals/${id}/check`).set("X-Producer-Slug", "loja-ana");

            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                settled: false,
                withdrawal: expect.objectContaining({ status: "AGUARDANDO_RESPOSTA" }),
            });
        });

        it("should fail a withdrawal the provider does not know, returning the reserve", async () => {
            const id = await stuckWithdrawal();
            provider.setWithdrawalLookup("unknown");

            const res = await request(app).post(`/withdrawals/${id}/check`).set("X-Producer-Slug", "loja-ana");

            expect(res.body.withdrawal.status).toBe("FALHOU");
            const after = await balance();
            expect(after.body.reservedCents).toBe(0);
            expect(after.body.availableCents).toBe(18717);
        });

        it("should not touch a settled withdrawal again", async () => {
            provider.setWithdrawalRegisterResult({ kind: "decided", status: "concluded" });
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            const created = await postWithdrawal(5000);
            provider.setWithdrawalLookup("rejected");

            const res = await request(app)
                .post(`/withdrawals/${created.body.id}/check`)
                .set("X-Producer-Slug", "loja-ana");

            expect(res.body).toEqual({
                settled: false,
                withdrawal: expect.objectContaining({ status: "CONCLUÍDO" }),
            });
        });

        it("should answer 404 for unknown withdrawal or producer", async () => {
            const missing = await request(app)
                .post("/withdrawals/wd_nao_existe/check")
                .set("X-Producer-Slug", "loja-ana");
            expect(missing.status).toBe(404);

            const wrongProducer = await request(app)
                .post("/withdrawals/wd_nao_existe/check")
                .set("X-Producer-Slug", "nao-existe");
            expect(wrongProducer.status).toBe(404);
        });
    });

    describe("GET /withdrawals", () => {
        beforeEach(async () => {
            await db.prisma.withdrawal.deleteMany({});
            await db.prisma.ledgerEntry.deleteMany({});
            provider.setWithdrawalRegisterResult({ kind: "decided", status: "concluded" });
        });

        it("should list only the producer's withdrawals", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            await postWithdrawal(1000);
            await seedTestProducer(db.prisma, "rafa-cursos");

            const mine = await request(app).get("/withdrawals").set("X-Producer-Slug", "loja-ana");
            const other = await request(app).get("/withdrawals").set("X-Producer-Slug", "rafa-cursos");

            expect(mine.body.withdrawals).toHaveLength(1);
            expect(other.body.withdrawals).toHaveLength(0);
        });

        it("should scope a single withdrawal to its producer", async () => {
            await createPaidCharge(19700);
            await db.prisma.ledgerEntry.updateMany({
                where: { type: "CREDIT" },
                data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
            });
            const created = await postWithdrawal(1000);
            await seedTestProducer(db.prisma, "duda-infoprodutos");

            const mine = await request(app).get(`/withdrawals/${created.body.id}`).set("X-Producer-Slug", "loja-ana");
            const foreign = await request(app)
                .get(`/withdrawals/${created.body.id}`)
                .set("X-Producer-Slug", "duda-infoprodutos");

            expect(mine.status).toBe(200);
            expect(mine.body.id).toBe(created.body.id);
            expect(foreign.status).toBe(404);
        });
    });
});
