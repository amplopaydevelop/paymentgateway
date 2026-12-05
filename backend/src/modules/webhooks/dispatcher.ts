// Despachante de webhooks (Etapa 3 Q2): envia deliveries PENDENTES vencidos,
// classifica a resposta e agenda a próxima tentativa ou entra em fila morta.
// Persistência primeiro: o estado vive no banco, o tick é só o motor —
// restart no meio do envio re-tenta (entrega at-least-once).

import type { PrismaClient } from "@prisma/client";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signWebhookBody } from "../../lib/webhook-signature.js";

const DEFAULT_RETRY_DELAYS_MS = [30_000, 150_000];
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_MS = 1_000;
/** T0, +30 s, +150 s no simulador = 3 tentativas por ciclo. */
const ATTEMPTS_PER_CYCLE = 3;
const MAX_BATCH = 20;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface DispatcherOptions {
    /** injetável nos testes; default: fetch global. */
    fetchImpl?: FetchLike;
    /** Espera entre tentativas do ciclo (default env WEBHOOK_RETRY_DELAYS_MS "30000,150000"). */
    retryDelaysMs?: number[];
    /** Timeout por tentativa (default env WEBHOOK_TIMEOUT_MS, 10000). */
    timeoutMs?: number;
    /** Periodicidade do tick (default env WEBHOOK_POLL_MS, 1000). */
    pollIntervalMs?: number;
    onError?: (error: unknown) => void;
}

export interface WebhookDispatcher {
    /** Envia tudo que está vencido; devolve quantas tentativas foram feitas. */
    processDue(): Promise<number>;
    /** Envia uma delivery específica (mesmo caminho do tick). */
    sendDelivery(deliveryId: string): Promise<void>;
    start(): void;
    stop(): void;
}

type Classification =
    | { kind: "success" }
    | { kind: "retryable"; outcome: "http_error" | "timeout" | "connection_error"; error: string }
    | { kind: "permanent"; outcome: "http_error"; error: string };

interface AttemptResult {
    classification: Classification;
    httpStatus: number | null;
}

function parseRetryDelays(raw: string | undefined): number[] {
    if (!raw) {
        return DEFAULT_RETRY_DELAYS_MS;
    }
    const values = raw
        .split(",")
        .map((part) => Number(part.trim()))
        .filter((value) => Number.isFinite(value) && value >= 0);
    return values.length === ATTEMPTS_PER_CYCLE - 1 ? values : DEFAULT_RETRY_DELAYS_MS;
}

function classifyResponse(res: Response): Classification {
    if (res.ok) {
        return { kind: "success" };
    }
    if (res.status >= 300 && res.status < 400) {
        // Redirect não é seguido (mudaria de host e a assinatura não vale —
        // Caso C): URL mudou, tentar de novo na mesma não resolve.
        return {
            kind: "permanent",
            outcome: "http_error",
            error: `redirecionado ${res.status} (não seguido — URL mudou)`,
        };
    }
    const error = `produtor respondeu ${res.status}`;
    if (res.status >= 400 && res.status < 500) {
        return { kind: "permanent", outcome: "http_error", error };
    }
    return { kind: "retryable", outcome: "http_error", error };
}

function classifyError(error: unknown): Classification {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
        return { kind: "retryable", outcome: "timeout", error: "timeout na resposta do produtor" };
    }
    const message = error instanceof Error ? error.message : "erro desconhecido";
    return { kind: "retryable", outcome: "connection_error", error: message };
}

async function attemptHttp(
    fetchImpl: FetchLike,
    url: string,
    body: string,
    secret: string,
    timestampSec: number,
    timeoutMs: number
): Promise<AttemptResult> {
    try {
        const res = await fetchImpl(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SIGNATURE_HEADER]: signWebhookBody(body, secret),
                [TIMESTAMP_HEADER]: String(timestampSec),
            },
            body,
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
        });
        return { classification: classifyResponse(res), httpStatus: res.status };
    } catch (error) {
        return { classification: classifyError(error), httpStatus: null };
    }
}

/** Próximo passo do ciclo: entregue, morta (4xx ou 3 tentativas) ou retry com espera. */
function nextState(
    attemptNumber: number,
    classification: Classification,
    delaysMs: number[],
    now: Date
): { status: "ENTREGUE" | "FALHOU" | "PENDENTE"; nextAttemptAt: Date | null } {
    if (classification.kind === "success") {
        return { status: "ENTREGUE", nextAttemptAt: null };
    }
    if (classification.kind === "permanent") {
        return { status: "FALHOU", nextAttemptAt: null };
    }
    const step = attemptNumber % ATTEMPTS_PER_CYCLE;
    if (step === 0) {
        return { status: "FALHOU", nextAttemptAt: null };
    }
    const delay = delaysMs[step - 1] ?? DEFAULT_RETRY_DELAYS_MS[step - 1] ?? 0;
    return { status: "PENDENTE", nextAttemptAt: new Date(now.getTime() + delay) };
}

async function recordAttempt(
    prisma: PrismaClient,
    delivery: {
        id: string;
        eventId: string;
        attempts: number;
        producerId: string;
        chargeId: string | null;
        payload: string;
    },
    attemptNumber: number,
    cycleAttempt: number,
    url: string,
    result: AttemptResult,
    durationMs: number,
    delaysMs: number[]
): Promise<void> {
    const now = new Date();
    const { classification } = result;
    const outcome = classification.kind === "success" ? "success" : classification.outcome;
    const error = classification.kind === "success" ? null : classification.error;
    // O ciclo (não o contador global) decide se desiste: o reenvio zera o
    // ciclo e a sequência recomeça em T0, +30 s, +150 s (Etapa 3 Q2).
    const next = nextState(cycleAttempt, classification, delaysMs, now);

    await prisma.$transaction([
        prisma.webhookAttempt.create({
            data: {
                deliveryId: delivery.id,
                attemptNumber,
                httpStatus: result.httpStatus,
                outcome,
                error,
                durationMs,
            },
        }),
        prisma.webhookDelivery.update({
            where: { id: delivery.id },
            // `attempts`/`cycleAttempts` já foram incrementados no claim.
            data: {
                lastAttemptAt: now,
                status: next.status,
                nextAttemptAt: next.nextAttemptAt,
            },
        }),
        prisma.timelineEvent.create({
            data: {
                entityType: "charge",
                entityId: delivery.chargeId ?? delivery.id,
                type: "webhook.attempt",
                message: `tentativa ${attemptNumber}: ${outcome}${result.httpStatus ? ` ${result.httpStatus}` : ""} em ${durationMs} ms`,
                data: JSON.stringify({
                    attempt: attemptNumber,
                    cycleAttempt,
                    outcome,
                    httpStatus: result.httpStatus,
                    durationMs,
                    url,
                }),
            },
        }),
        ...(next.status === "FALHOU"
            ? [
                  prisma.timelineEvent.create({
                      data: {
                          entityType: "charge",
                          entityId: delivery.chargeId ?? delivery.id,
                          type: "webhook.failed",
                          message: `webhook ${delivery.eventId} desistiu após ${cycleAttempt} tentativa(s) no ciclo: ${error ?? "falha"}`,
                          data: JSON.stringify({
                              attempts: attemptNumber,
                              cycleAttempts: cycleAttempt,
                              eventId: delivery.eventId,
                          }),
                      },
                  }),
              ]
            : []),
    ]);
}

export function createWebhookDispatcher(prisma: PrismaClient, options: DispatcherOptions = {}): WebhookDispatcher {
    const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
    const delaysMs = options.retryDelaysMs ?? parseRetryDelays(process.env.WEBHOOK_RETRY_DELAYS_MS);
    const timeoutMs = options.timeoutMs ?? resolvePositiveInt(process.env.WEBHOOK_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
    const pollIntervalMs = options.pollIntervalMs ?? resolvePositiveInt(process.env.WEBHOOK_POLL_MS, DEFAULT_POLL_MS);
    const onError = options.onError ?? (() => undefined);
    let timer: NodeJS.Timeout | null = null;

    async function sendDelivery(deliveryId: string): Promise<void> {
        const delivery = await prisma.webhookDelivery.findUnique({
            where: { id: deliveryId },
            include: { producer: true },
        });
        if (!delivery || delivery.status !== "PENDENTE") {
            return;
        }
        // Claim atômico: com poll de 1 s e timeout de 10 s, dois ticks podem
        // ler a mesma delivery — só quem incrementa os contadores ganha o
        // direito de enviar (senão: envio duplicado e log de tentativa
        // conflitante no unique de (deliveryId, attemptNumber)).
        const claim = await prisma.webhookDelivery.updateMany({
            where: {
                id: delivery.id,
                status: "PENDENTE",
                attempts: delivery.attempts,
                cycleAttempts: delivery.cycleAttempts,
            },
            data: { attempts: delivery.attempts + 1, cycleAttempts: delivery.cycleAttempts + 1 },
        });
        if (claim.count === 0) {
            return;
        }
        const attemptNumber = delivery.attempts + 1;
        const cycleAttempt = delivery.cycleAttempts + 1;
        // attempt injetado aqui: corpo muda por tentativa, assinatura cobre o corpo exato enviado.
        const body = JSON.stringify({ ...JSON.parse(delivery.payload), attempt: cycleAttempt });
        const startedAt = Date.now();
        const result = await attemptHttp(
            fetchImpl,
            delivery.producer.webhookUrl,
            body,
            delivery.producer.webhookSecret,
            Math.floor(startedAt / 1000),
            timeoutMs
        );
        await recordAttempt(
            prisma,
            delivery,
            attemptNumber,
            cycleAttempt,
            delivery.producer.webhookUrl,
            result,
            Date.now() - startedAt,
            delaysMs
        );
    }

    let tickRunning = false;

    async function processDue(): Promise<number> {
        if (tickRunning) {
            // Tick anterior ainda em voo (produtor lento/offline): não sobrepor.
            return 0;
        }
        tickRunning = true;
        try {
            const due = await prisma.webhookDelivery.findMany({
                where: { status: "PENDENTE", nextAttemptAt: { lte: new Date() } },
                orderBy: { nextAttemptAt: "asc" },
                take: MAX_BATCH,
                select: { id: true },
            });
            for (const item of due) {
                await sendDelivery(item.id);
            }
            return due.length;
        } finally {
            tickRunning = false;
        }
    }

    return {
        processDue,
        sendDelivery,
        start() {
            if (timer) {
                return;
            }
            timer = setInterval(() => {
                void processDue().catch((error: unknown) => onError(error));
            }, pollIntervalMs);
            timer.unref();
        },
        stop() {
            if (timer) {
                clearInterval(timer);
                timer = null;
            }
        },
    };
}

function resolvePositiveInt(raw: string | undefined, fallback: number): number {
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
}
