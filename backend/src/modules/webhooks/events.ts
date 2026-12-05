// Montagem e enfileiramento de eventos de webhook (Etapa 3 Q1).
// Módulo independente dos charges: aceita fatos planos, sem ciclo de import.

import type { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

export type WebhookEventType = "payment.approved" | "payment.rejected" | "payment.failed";

/** Status da cobrança que dispara webhook e o tipo de evento correspondente. */
export const WEBHOOK_TRIGGER_STATUSES: Readonly<Record<string, WebhookEventType>> = {
    PAGO: "payment.approved",
    RECUSADO: "payment.rejected",
    FALHOU: "payment.failed",
};

type Tx = Prisma.TransactionClient | PrismaClient;

/** Fatos da cobrança necessários para montar o evento (sem dependência do módulo). */
export interface ChargeFacts {
    id: string;
    producerId: string;
    amountCents: number;
    method: string;
    buyerName: string;
    buyerEmail: string;
}

export interface WebhookDeliveryData {
    eventId: string;
    producerId: string;
    chargeId: string;
    type: WebhookEventType;
    payload: string;
    status: "PENDENTE";
    nextAttemptAt: Date;
}

export function webhookTypeForStatus(status: string): WebhookEventType | null {
    return WEBHOOK_TRIGGER_STATUSES[status] ?? null;
}

/** Nome mascarado: "Ana Ficticia" → "A***" (sem PII no evento). */
export function maskName(name: string): string {
    const trimmed = name.trim();
    return trimmed.length <= 1 ? "***" : `${trimmed[0]}***`;
}

/** E-mail mascarado: "ana@example.com" → "a***@example.com". */
export function maskEmail(email: string): string {
    const at = email.indexOf("@");
    if (at < 1) {
        return "***";
    }
    return `${email[0]}***${email.slice(at)}`;
}

/**
 * Corpo base do evento — `attempt` NÃO entra aqui: ele muda a cada tentativa e
 * é injetado no envio, sobre o corpo que é assinado (DECISOES 37).
 */
export function buildEventPayload(
    charge: ChargeFacts,
    type: WebhookEventType,
    now: Date
): { eventId: string; payload: string } {
    const eventId = `EV-${randomUUID()}`;
    const payload = JSON.stringify({
        event_id: eventId,
        type,
        created_at: now.toISOString(),
        charge: {
            id: charge.id,
            amount: charge.amountCents,
            method: charge.method,
            buyer: { name: maskName(charge.buyerName), email: maskEmail(charge.buyerEmail) },
        },
    });
    return { eventId, payload };
}

/**
 * Dados do `WebhookDelivery` para uma transição, ou null se o status não
 * dispara webhook (PENDENTE, EXPIRADO, AGUARDANDO_RESPOSTA).
 */
export function buildWebhookDelivery(charge: ChargeFacts, newStatus: string, now: Date): WebhookDeliveryData | null {
    const type = webhookTypeForStatus(newStatus);
    if (!type) {
        return null;
    }
    const { eventId, payload } = buildEventPayload(charge, type, now);
    return {
        eventId,
        producerId: charge.producerId,
        chargeId: charge.id,
        type,
        payload,
        status: "PENDENTE",
        nextAttemptAt: now,
    };
}

/** Enfileira na MESMA transação da transição/criação (evento nunca sobrevive sozinho). */
export async function enqueueChargeWebhook(
    tx: Tx,
    charge: ChargeFacts,
    newStatus: string,
    now: Date
): Promise<boolean> {
    const data = buildWebhookDelivery(charge, newStatus, now);
    if (!data) {
        return false;
    }
    await tx.webhookDelivery.create({ data });
    return true;
}
