import { Router, type Request, type Response } from "express";
import type { PrismaClient } from "@prisma/client";

interface WebhookDeps {
    prisma: PrismaClient;
}

function errorBody(code: string, message: string) {
    return { error: { code, message } };
}

function deliveryView(delivery: {
    id: string;
    eventId: string;
    type: string;
    status: string;
    attempts: number;
    cycleAttempts: number;
    chargeId: string | null;
    nextAttemptAt: Date | null;
    lastAttemptAt: Date | null;
    createdAt: Date;
    attemptLogs: {
        attemptNumber: number;
        httpStatus: number | null;
        outcome: string;
        error: string | null;
        durationMs: number | null;
        createdAt: Date;
    }[];
}) {
    return {
        id: delivery.id,
        eventId: delivery.eventId,
        type: delivery.type,
        status: delivery.status,
        attempts: delivery.attempts,
        cycleAttempts: delivery.cycleAttempts,
        chargeId: delivery.chargeId,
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
    };
}

/**
 * Reenvio sob demanda (tela de suporte, Etapa 3 Q2): só para delivery em
 * fila morta; reinicia o ciclo imediato (T0) preservando o histórico de
 * tentativas — `attemptNumber` continua crescente.
 */
export function webhooksRouter(deps: WebhookDeps): Router {
    const router = Router();

    router.post("/:id/resend", async (req: Request, res: Response) => {
        const slug = req.get("X-Producer-Slug") ?? "";
        const producer = await deps.prisma.producer.findUnique({ where: { slug } });
        if (!producer) {
            res.status(404).json(errorBody("producer_not_found", "X-Producer-Slug não encontrado"));
            return;
        }
        const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const delivery = await deps.prisma.webhookDelivery.findUnique({
            where: { id: rawId ?? "" },
            include: { attemptLogs: { orderBy: { attemptNumber: "asc" } } },
        });
        if (!delivery || delivery.producerId !== producer.id) {
            res.status(404).json(errorBody("webhook_not_found", "webhook não encontrado"));
            return;
        }
        if (delivery.status !== "FALHOU") {
            res.status(409).json(errorBody("not_failed", "só webhook em fila morta pode ser reenviado"));
            return;
        }
        const now = new Date();
        const updated = await deps.prisma.$transaction([
            deps.prisma.webhookDelivery.update({
                where: { id: delivery.id },
                // Zera o ciclo: a sequência recomeça em T0, +30 s, +150 s —
                // o contador global (`attempts`) fica para o histórico.
                data: { status: "PENDENTE", nextAttemptAt: now, cycleAttempts: 0 },
            }),
            deps.prisma.timelineEvent.create({
                data: {
                    entityType: "charge",
                    entityId: delivery.chargeId ?? delivery.id,
                    type: "webhook.resent",
                    message: `reenvio solicitado para ${delivery.eventId} (reinicia o ciclo)`,
                    data: JSON.stringify({ eventId: delivery.eventId, attemptsSoFar: delivery.attempts }),
                },
            }),
        ]);
        res.json({ delivery: deliveryView({ ...delivery, ...updated[0] }) });
    });

    return router;
}
