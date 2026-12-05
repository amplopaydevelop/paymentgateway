import type { PrismaClient } from "@prisma/client";
import type { ChargeStatus } from "../../domain/charge-states.js";
import { isUniqueViolation } from "../../lib/prisma-errors.js";
import type { FieldError } from "./charges.service.js";
import { applyChargeTransition } from "./transitions.js";

/** Aviso do provedor ao gateway (Etapa 2 Q3): event_id único = dedup. */
const CALLBACK_TYPES = ["payment.approved", "payment.rejected"] as const;

export type CallbackResult =
    | { kind: "applied"; status: string }
    | { kind: "noop"; status: string }
    | { kind: "duplicate" }
    | { kind: "invalid"; details: FieldError[] }
    | { kind: "unknown_charge" }
    | { kind: "amount_mismatch"; status: string };

type ParsedCallback = { eventId: string; type: (typeof CALLBACK_TYPES)[number]; chargeId: string; amount: number };
type ValidationResult = { ok: true; value: ParsedCallback } | { ok: false; details: FieldError[] };

function checkEventId(value: unknown): FieldError | null {
    if (typeof value !== "string" || value.trim().length === 0 || value.length > 200) {
        return { field: "eventId", message: "identificador único do aviso, 1 a 200 caracteres" };
    }
    return null;
}

function checkType(value: unknown): FieldError | null {
    if (typeof value !== "string" || !(CALLBACK_TYPES as readonly string[]).includes(value)) {
        return { field: "type", message: '"payment.approved" ou "payment.rejected"' };
    }
    return null;
}

function checkChargeId(value: unknown): FieldError | null {
    if (typeof value !== "string" || value.trim().length === 0 || value.length > 100) {
        return { field: "chargeId", message: "id da cobrança (ch_...)" };
    }
    return null;
}

function checkAmount(value: unknown): FieldError | null {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
        return { field: "amount", message: "inteiro positivo em centavos" };
    }
    return null;
}

function validateCallback(input: unknown): ValidationResult {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
        return { ok: false, details: [{ field: "body", message: "esperado um objeto JSON" }] };
    }
    const raw = input as Record<string, unknown>;
    const errors = [
        checkEventId(raw.eventId),
        checkType(raw.type),
        checkChargeId(raw.chargeId),
        checkAmount(raw.amount),
    ];
    const details = errors.filter((error): error is FieldError => error !== null);
    if (details.length > 0) {
        return { ok: false, details };
    }
    return {
        ok: true,
        value: {
            eventId: raw.eventId as string,
            type: raw.type as ParsedCallback["type"],
            chargeId: raw.chargeId as string,
            amount: raw.amount as number,
        },
    };
}

async function recordCallback(
    prisma: PrismaClient,
    value: ParsedCallback,
    payload: string,
    chargeId: string | null,
    processedAt: Date | null
): Promise<"recorded" | "duplicate"> {
    try {
        await prisma.providerCallback.create({
            data: { eventId: value.eventId, chargeId, type: value.type, payload, processedAt },
        });
        return "recorded";
    } catch (error) {
        // Corrida: outro aviso com o mesmo event_id gravou primeiro — dedup vence.
        if (isUniqueViolation(error)) {
            return "duplicate";
        }
        throw error;
    }
}

async function recordMismatch(
    prisma: PrismaClient,
    charge: { id: string; status: string; amountCents: number },
    value: ParsedCallback,
    payload: string
): Promise<CallbackResult> {
    // Valor divergente: registra como prova, mas não mexe no status.
    try {
        await prisma.$transaction([
            prisma.providerCallback.create({
                data: { eventId: value.eventId, chargeId: charge.id, type: value.type, payload, processedAt: null },
            }),
            prisma.timelineEvent.create({
                data: {
                    entityType: "charge",
                    entityId: charge.id,
                    type: "charge.callback_ignored",
                    message: `callback ${value.eventId} ignorado: valor divergente (esperado ${charge.amountCents}, recebido ${value.amount})`,
                    data: JSON.stringify({
                        eventId: value.eventId,
                        expected: charge.amountCents,
                        received: value.amount,
                    }),
                },
            }),
        ]);
    } catch (error) {
        if (isUniqueViolation(error)) {
            return { kind: "duplicate" };
        }
        throw error;
    }
    return { kind: "amount_mismatch", status: charge.status };
}

async function applyOutcome(
    prisma: PrismaClient,
    charge: { id: string; status: string },
    value: ParsedCallback,
    payload: string
): Promise<CallbackResult> {
    const target: ChargeStatus = value.type === "payment.approved" ? "PAGO" : "RECUSADO";
    try {
        // Transação interativa: INSERT do event_id + transição (guard de
        // status no UPDATE) + evento na MESMA atomicidade; aviso repetido →
        // P2002 aqui → duplicate (E2Q3).
        return await prisma.$transaction(async (tx) => {
            await tx.providerCallback.create({
                data: {
                    eventId: value.eventId,
                    chargeId: charge.id,
                    type: value.type,
                    payload,
                    processedAt: new Date(),
                },
            });
            const applied = await applyChargeTransition(tx, charge, target, {
                reason: `aviso do provedor (${value.eventId})`,
                data: { eventId: value.eventId, source: "provider_callback" },
            });
            if (applied) {
                return { kind: "applied", status: target } satisfies CallbackResult;
            }
            // Desfecho já dado (ou corrida perdida): o event_id fica gravado
            // como prova de que o aviso chegou, sem efeito no status.
            const fresh = await tx.charge.findUnique({ where: { id: charge.id }, select: { status: true } });
            return { kind: "noop", status: fresh?.status ?? charge.status } satisfies CallbackResult;
        });
    } catch (error) {
        if (isUniqueViolation(error)) {
            return { kind: "duplicate" };
        }
        throw error;
    }
}

/**
 * Recebe um aviso do provedor e aplica o efeito na cobrança (E2Q3):
 * INSERT do event_id + transição de status na MESMA transação; aviso repetido
 * → conflito no UNIQUE → 200 sem efeito.
 */
export async function handleProviderCallback(deps: { prisma: PrismaClient }, input: unknown): Promise<CallbackResult> {
    const parsed = validateCallback(input);
    if (!parsed.ok) {
        return { kind: "invalid", details: parsed.details };
    }
    const value = parsed.value;
    const payload = JSON.stringify(input);

    const existing = await deps.prisma.providerCallback.findUnique({ where: { eventId: value.eventId } });
    if (existing) {
        return { kind: "duplicate" };
    }

    const charge = await deps.prisma.charge.findUnique({ where: { id: value.chargeId } });
    if (!charge) {
        // Guarda a evidência mesmo sem cobrança correspondente (investigação).
        const recorded = await recordCallback(deps.prisma, value, payload, null, null);
        return recorded === "duplicate" ? { kind: "duplicate" } : { kind: "unknown_charge" };
    }

    if (charge.amountCents !== value.amount) {
        return recordMismatch(deps.prisma, charge, value, payload);
    }
    return applyOutcome(deps.prisma, charge, value, payload);
}
