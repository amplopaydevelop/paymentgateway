import { Router, type Request, type Response } from "express";
import type { PrismaClient } from "@prisma/client";
import type { ProviderClient } from "../provider/provider-client.js";
import { checkCharge, createCharge, getCharge, type CreateChargeResult, type FieldError } from "./charges.service.js";

interface ChargeDeps {
    prisma: PrismaClient;
    provider: ProviderClient;
}

function errorBody(code: string, message: string, details?: FieldError[]) {
    return details ? { error: { code, message, details } } : { error: { code, message } };
}

/**
 * `data` é JSON gravado por nós, mas a coluna aceita string livre: uma linha
 * corrompida não pode derrubar a linha do tempo inteira (vira `null`).
 */
function parseEventData(raw: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

function mapCreateResult(result: CreateChargeResult, res: Response): void {
    switch (result.kind) {
        case "created":
            res.status(201).json(result.body);
            return;
        case "replayed":
            // Mesma chave + mesmo payload = a mesma cobrança de volta (ESPECIFICACAO E1Q3).
            res.status(200).json(result.body);
            return;
        case "invalid":
            res.status(400).json(errorBody("validation_error", "dados da cobrança inválidos", result.details));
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
        case "conflict":
            res.status(409).json(
                errorBody("idempotency_conflict", "Idempotency-Key reutilizada com payload diferente")
            );
            return;
        case "in_progress":
            res.set("Retry-After", "1");
            res.status(409).json(errorBody("request_in_progress", "pedido com esta chave ainda processando"));
            return;
    }
}

export function chargesRouter(deps: ChargeDeps): Router {
    const router = Router();

    router.post("/", async (req: Request, res: Response) => {
        const result = await createCharge(deps, {
            producerSlug: req.get("X-Producer-Slug") ?? "",
            idempotencyKey: req.get("Idempotency-Key") ?? undefined,
            input: req.body,
        });
        mapCreateResult(result, res);
    });

    router.get("/:id", async (req: Request, res: Response) => {
        const slug = req.get("X-Producer-Slug") ?? "";
        const producer = await deps.prisma.producer.findUnique({ where: { slug } });
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const charge = await getCharge(deps, rawId ?? "", producer.id);
        if (!charge) {
            res.status(404).json(errorBody("charge_not_found", "cobrança não encontrada"));
            return;
        }
        res.json(charge);
    });

    // Avisos do evento desta cobrança + histórico de tentativas (tela de suporte).
    router.get("/:id/webhooks", async (req: Request, res: Response) => {
        const slug = req.get("X-Producer-Slug") ?? "";
        const producer = await deps.prisma.producer.findUnique({ where: { slug } });
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const charge = await deps.prisma.charge.findUnique({ where: { id: rawId ?? "" } });
        if (!charge || charge.producerId !== producer.id) {
            res.status(404).json(errorBody("charge_not_found", "cobrança não encontrada"));
            return;
        }
        const deliveries = await deps.prisma.webhookDelivery.findMany({
            where: { chargeId: charge.id },
            include: { attemptLogs: { orderBy: { attemptNumber: "asc" } } },
            orderBy: { createdAt: "asc" },
        });
        res.json({
            deliveries: deliveries.map((delivery) => ({
                id: delivery.id,
                eventId: delivery.eventId,
                type: delivery.type,
                status: delivery.status,
                attempts: delivery.attempts,
                cycleAttempts: delivery.cycleAttempts,
                nextAttemptAt: delivery.nextAttemptAt?.toISOString() ?? null,
                lastAttemptAt: delivery.lastAttemptAt?.toISOString() ?? null,
                createdAt: delivery.createdAt.toISOString(),
                attemptLogs: delivery.attemptLogs.map((log) => ({
                    attempt: log.attemptNumber,
                    httpStatus: log.httpStatus,
                    outcome: log.outcome,
                    error: log.error,
                    durationMs: log.durationMs,
                    at: log.createdAt.toISOString(),
                })),
            })),
        });
    });

    // Linha do tempo da cobrança (tela de suporte): eventos de estado,
    // tentativas de webhook e evidências, em ordem cronológica.
    router.get("/:id/timeline", async (req: Request, res: Response) => {
        const slug = req.get("X-Producer-Slug") ?? "";
        const producer = await deps.prisma.producer.findUnique({ where: { slug } });
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const charge = await deps.prisma.charge.findUnique({ where: { id: rawId ?? "" } });
        if (!charge || charge.producerId !== producer.id) {
            res.status(404).json(errorBody("charge_not_found", "cobrança não encontrada"));
            return;
        }
        const events = await deps.prisma.timelineEvent.findMany({
            where: { entityType: "charge", entityId: charge.id },
            // Tie-break por id: eventos no mesmo milissegundo (tentativa +
            // falha no mesmo tick) precisam de ordem determinística no SQLite.
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        res.json({
            timeline: events.map((event) => ({
                id: event.id,
                type: event.type,
                message: event.message,
                data: event.data ? parseEventData(event.data) : null,
                at: event.createdAt.toISOString(),
            })),
        });
    });

    // Consulta sob demanda ao provedor (timeout, Caso A/B, tela de suporte).
    router.post("/:id/check", async (req: Request, res: Response) => {
        const slug = req.get("X-Producer-Slug") ?? "";
        const producer = await deps.prisma.producer.findUnique({ where: { slug } });
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const result = await checkCharge(deps, rawId ?? "", producer.id);
        if (result.kind === "not_found" || !result.view) {
            res.status(404).json(errorBody("charge_not_found", "cobrança não encontrada"));
            return;
        }
        res.json({ charge: result.view, providerStatus: result.providerStatus, changed: result.changed });
    });

    return router;
}
