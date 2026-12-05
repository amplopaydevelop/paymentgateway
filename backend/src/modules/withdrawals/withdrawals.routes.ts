import { Router, type Request, type Response } from "express";
import type { PrismaClient } from "@prisma/client";
import { computeBalance } from "./ledger.js";
import {
    checkWithdrawal,
    createWithdrawal,
    getWithdrawal,
    listWithdrawals,
    type CreateWithdrawalResult,
    type WithdrawalDeps,
} from "./withdrawals.service.js";

interface BalanceDeps {
    prisma: PrismaClient;
}

function errorBody(code: string, message: string, details?: string[]) {
    return details ? { error: { code, message, details } } : { error: { code, message } };
}

function mapCreateResult(result: CreateWithdrawalResult, res: Response): void {
    switch (result.kind) {
        case "created":
            res.status(201).json(result.withdrawal);
            return;
        case "replayed":
            res.status(200).json(result.withdrawal);
            return;
        case "invalid":
            res.status(400).json(errorBody("validation_error", "dados do saque inválidos", result.details));
            return;
        case "missing_key":
            res.status(400).json(errorBody("idempotency_key_required", "envie o cabeçalho Idempotency-Key"));
            return;
        case "invalid_key":
            res.status(400).json(errorBody("idempotency_key_invalid", "Idempotency-Key com até 255 caracteres"));
            return;
        case "unknown_producer":
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        case "insufficient_balance":
            res.status(422).json(
                errorBody(
                    "insufficient_balance",
                    `saldo disponível de ${result.availableCents} ct insuficiente para o saque`
                )
            );
            return;
        case "conflict":
            res.status(409).json(
                errorBody("idempotency_conflict", "Idempotency-Key reutilizada com payload diferente")
            );
            return;
        case "stuck":
            res.set("Retry-After", "1");
            res.status(409).json(errorBody("request_in_progress", "pedido com esta chave ainda processando"));
            return;
        case "provider_error":
            res.status(502).json(errorBody("provider_error", result.reason));
            return;
    }
}

/** Resolve o produtor pelo `X-Producer-Slug` — null = 404 no chamador. */
async function resolveProducer(prisma: PrismaClient, req: Request) {
    const slug = req.get("X-Producer-Slug") ?? "";
    return prisma.producer.findUnique({ where: { slug } });
}

export function withdrawalsRouter(deps: WithdrawalDeps): Router {
    const router = Router();

    router.post("/", async (req: Request, res: Response) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const result = await createWithdrawal(deps, {
            producerSlug: req.get("X-Producer-Slug") ?? "",
            idempotencyKey: req.get("Idempotency-Key") ?? undefined,
            amountCents: typeof body.amountCents === "number" ? body.amountCents : Number.NaN,
        });
        mapCreateResult(result, res);
    });

    router.get("/", async (req: Request, res: Response) => {
        const producer = await resolveProducer(deps.prisma, req);
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        res.json({ withdrawals: await listWithdrawals(deps, producer.id) });
    });

    router.get("/:id", async (req: Request, res: Response) => {
        const producer = await resolveProducer(deps.prisma, req);
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const withdrawal = await getWithdrawal(deps, rawId ?? "", producer.id);
        if (!withdrawal) {
            res.status(404).json(errorBody("withdrawal_not_found", "saque não encontrado"));
            return;
        }
        res.json(withdrawal);
    });

    // Conciliação manual: consulta o provedor e aplica o desfecho (E5Q3).
    router.post("/:id/check", async (req: Request, res: Response) => {
        const producer = await resolveProducer(deps.prisma, req);
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const result = await checkWithdrawal(deps, rawId ?? "", producer.id);
        if (result.kind === "not_found") {
            res.status(404).json(errorBody("withdrawal_not_found", "saque não encontrado"));
            return;
        }
        res.json({ withdrawal: result.withdrawal, settled: result.kind === "settled" });
    });

    return router;
}

/** Saldo derivado dos lançamentos + últimas linhas do ledger (painel do produtor). */
export function balanceRouter(deps: BalanceDeps): Router {
    const router = Router();

    router.get("/", async (req: Request, res: Response) => {
        const producer = await resolveProducer(deps.prisma, req);
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const [balance, entries] = await Promise.all([
            computeBalance(deps.prisma, producer.id),
            deps.prisma.ledgerEntry.findMany({
                where: { producerId: producer.id },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                take: 20,
            }),
        ]);
        res.json({
            ...balance,
            entries: entries.map((entry) => ({
                id: entry.id,
                type: entry.type,
                amountCents: entry.amountCents,
                description: entry.description,
                chargeId: entry.chargeId,
                withdrawalId: entry.withdrawalId,
                createdAt: entry.createdAt.toISOString(),
            })),
        });
    });

    return router;
}
