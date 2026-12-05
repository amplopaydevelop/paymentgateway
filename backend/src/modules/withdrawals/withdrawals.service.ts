import type { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { sha256Hex, stableStringify } from "../../lib/hash.js";
import { isUniqueViolation } from "../../lib/prisma-errors.js";
import type { ProviderClient, WithdrawalLookup, WithdrawalRegisterResult } from "../provider/provider-client.js";
import { withdrawalOriginsFor, type WithdrawalStatus } from "../../domain/withdrawal-states.js";
import { computeBalance, debitWithdrawal, reserveForWithdrawal, reverseWithdrawalReserve } from "./ledger.js";

const WITHDRAWAL_ID_PREFIX = "wd_";
const MAX_KEY_LENGTH = 255;

export interface WithdrawalDeps {
    prisma: PrismaClient;
    provider: ProviderClient;
}

export interface CreateWithdrawalParams {
    producerSlug: string;
    idempotencyKey?: string;
    amountCents: number;
}

export type CreateWithdrawalResult =
    | { kind: "missing_key" }
    | { kind: "invalid_key" }
    | { kind: "invalid"; details: string[] }
    | { kind: "unknown_producer" }
    | { kind: "insufficient_balance"; availableCents: number }
    | { kind: "created"; withdrawal: WithdrawalView }
    | { kind: "replayed"; withdrawal: WithdrawalView }
    | { kind: "conflict" }
    | { kind: "stuck" }
    | { kind: "provider_error"; reason: string };

export interface WithdrawalView {
    id: string;
    status: string;
    amountCents: number;
    providerRef: string | null;
    failureReason: string | null;
    createdAt: string;
    updatedAt: string;
}

/**
 * Valida o corpo de um pedido de saque. Valor tem que ser inteiro > 0 —
 * dinheiro nunca é float (regra da casa, DECISOES 12).
 */
export function validateWithdrawalInput(
    input: unknown
): { ok: true; amountCents: number } | { ok: false; details: string[] } {
    const body = (input ?? {}) as Record<string, unknown>;
    const details: string[] = [];
    const amount = body.amountCents;
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
        details.push("amountCents deve ser inteiro positivo (centavos)");
    }
    return details.length > 0 ? { ok: false, details } : { ok: true, amountCents: amount as number };
}

function newWithdrawalId(): string {
    return `${WITHDRAWAL_ID_PREFIX}${randomUUID().replaceAll("-", "")}`;
}

function toWithdrawalView(row: {
    id: string;
    status: string;
    amountCents: number;
    providerRef: string | null;
    failureReason: string | null;
    createdAt: Date;
    updatedAt: Date;
}): WithdrawalView {
    return {
        id: row.id,
        status: row.status,
        amountCents: row.amountCents,
        providerRef: row.providerRef,
        failureReason: row.failureReason,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

/** Chave efetiva da idempotência: escopada por produtor (igual às cobranças). */
export function effectiveIdempotencyKey(producerId: string, key: string): string {
    return `${producerId}:withdrawal:${key}`;
}

export function hashWithdrawalRequest(input: unknown): string {
    return sha256Hex(stableStringify(input));
}

type Tx = Prisma.TransactionClient | PrismaClient;

/** Aplica transição de status com guard CAS — mesmo desenho das cobranças. */
async function applyWithdrawalTransition(
    tx: Tx,
    withdrawal: { id: string; status: string },
    to: WithdrawalStatus,
    reason: string
): Promise<boolean> {
    const origins = withdrawalOriginsFor(to);
    if (!origins.includes(withdrawal.status as WithdrawalStatus)) {
        return false;
    }
    const updated = await tx.withdrawal.updateMany({
        where: { id: withdrawal.id, status: { in: [...origins] } },
        data: { status: to, failureReason: reason, updatedAt: new Date() },
    });
    return updated.count === 1;
}

/** Desfecho final do saque junto do lançamento correspondente no ledger. */
async function settleWithdrawal(
    tx: Tx,
    withdrawal: { id: string; producerId: string; amountCents: number; status: string },
    to: Extract<WithdrawalStatus, "CONCLUÍDO" | "RECUSADO" | "FALHOU">,
    reason: string
): Promise<boolean> {
    const applied = await applyWithdrawalTransition(tx, withdrawal, to, reason);
    if (!applied) {
        return false;
    }
    if (to === "CONCLUÍDO") {
        // Reserva vira débito (E5Q1): REVERSAL devolve ao disponível e DEBIT
        // tira de verdade — total e disponível caem pelo valor do saque.
        await reverseWithdrawalReserve(tx, {
            withdrawalId: withdrawal.id,
            producerId: withdrawal.producerId,
            amountCents: withdrawal.amountCents,
            description: "estorno da reserva do saque",
        });
        await debitWithdrawal(tx, {
            withdrawalId: withdrawal.id,
            producerId: withdrawal.producerId,
            amountCents: withdrawal.amountCents,
            description: "saque concluído",
        });
    } else if (to === "RECUSADO" || to === "FALHOU") {
        // Recusa/falha devolve a reserva — o dinheiro continua disponível.
        await reverseWithdrawalReserve(tx, {
            withdrawalId: withdrawal.id,
            producerId: withdrawal.producerId,
            amountCents: withdrawal.amountCents,
            description: to === "RECUSADO" ? "saque recusado pelo provedor" : "saque falhou antes de confirmar",
        });
    }
    return true;
}

/**
 * Consulta o provedor e aplica o desfecho — a conciliação do saque (E5Q3).
 * `pending` deixa em AGUARDANDO_RESPOSTA (a espera continua); `unknown`
 * (404) só fecha como FALHOU se ainda não houver desfecho.
 */
async function reconcileWithdrawal(
    deps: WithdrawalDeps,
    withdrawal: { id: string; producerId: string; amountCents: number; status: string; providerRef: string | null },
    lookup: WithdrawalLookup
): Promise<WithdrawalView | null> {
    if (lookup === "unreachable" || lookup === "pending") {
        // Não sei ≠ não existe (DECISOES 36): segue em AGUARDANDO_RESPOSTA.
        return null;
    }
    const settled = await deps.prisma.$transaction(async (tx) => {
        if (lookup === "concluded") {
            return settleWithdrawal(tx, withdrawal, "CONCLUÍDO", "confirmado na conciliação");
        }
        if (lookup === "rejected") {
            return settleWithdrawal(tx, withdrawal, "RECUSADO", "recusado na conciliação");
        }
        // unknown: o provedor não tem o registro — a transferência não
        // aconteceu; devolve a reserva.
        return settleWithdrawal(tx, withdrawal, "FALHOU", "provedor não conhece o saque");
    });
    if (!settled) {
        return null;
    }
    const row = await deps.prisma.withdrawal.findUnique({ where: { id: withdrawal.id } });
    return row ? toWithdrawalView(row) : null;
}

/**
 * Cria um pedido de saque: reserva o valor (ledger), chama o provedor e
 * aplica o desfecho. Idempotente pela `Idempotency-Key` — replay devolve o
 * mesmo pedido, chave repetida com corpo diferente dá conflito.
 */
/** Replay/conflito/presa de uma `Idempotency-Key` já existente. */
function resolveExistingWithdrawal(
    existing: { requestHash: string; responseBody: string; entityId: string },
    requestHash: string,
    deps: WithdrawalDeps
): Promise<CreateWithdrawalResult> | CreateWithdrawalResult {
    if (existing.requestHash !== requestHash) {
        return { kind: "conflict" };
    }
    if (existing.responseBody === "") {
        return { kind: "stuck" };
    }
    return deps.prisma.withdrawal
        .findUnique({ where: { id: existing.entityId } })
        .then((row) => (row ? { kind: "replayed", withdrawal: toWithdrawalView(row) } : { kind: "stuck" }));
}

/**
 * Aplica o desfecho do registro no provedor: `decided` fecha com o ledger,
 * `unavailable` tenta a conciliação e, sem resposta, espera em
 * AGUARDANDO_RESPOSTA (Caso B).
 */
async function applyRegisterOutcome(
    deps: WithdrawalDeps,
    row: {
        id: string;
        producerId: string;
        amountCents: number;
        status: string;
        providerRef: string | null;
        failureReason: string | null;
        createdAt: Date;
        updatedAt: Date;
    },
    register: WithdrawalRegisterResult,
    key: string
): Promise<WithdrawalView> {
    if (register.kind === "decided") {
        const to = register.status === "concluded" ? "CONCLUÍDO" : "RECUSADO";
        const reason = register.status === "rejected" ? "recusado pelo provedor" : "aprovado no registro";
        await deps.prisma.$transaction((tx) => settleWithdrawal(tx, row, to, reason));
        const settled = await deps.prisma.withdrawal.findUnique({ where: { id: row.id } });
        return toWithdrawalView(settled ?? row);
    }
    if (register.kind === "pending") {
        const waiting = await deps.prisma.withdrawal.update({
            where: { id: row.id },
            data: { status: "AGUARDANDO_RESPOSTA", providerRef: key },
        });
        return toWithdrawalView(waiting);
    }
    // Resposta não chegou (timeout, 5xx): não sei o desfecho — tenta saber
    // via consulta (E5Q3), senão espera em AGUARDANDO_RESPOSTA.
    const reconciled = await reconcileWithdrawal(deps, row, await deps.provider.getWithdrawal(key));
    if (reconciled) {
        return reconciled;
    }
    const waiting = await deps.prisma.withdrawal.update({
        where: { id: row.id },
        data: { status: "AGUARDANDO_RESPOSTA", failureReason: register.reason, providerRef: key },
    });
    return toWithdrawalView(waiting);
}

/** Validação de entrada do pedido — devolve o erro ou os dados saneados. */
function validateRequest(
    params: CreateWithdrawalParams
): { error: CreateWithdrawalResult } | { key: string; amountCents: number } {
    const key = params.idempotencyKey?.trim();
    if (!key) {
        return { error: { kind: "missing_key" } };
    }
    if (key.length > MAX_KEY_LENGTH) {
        return { error: { kind: "invalid_key" } };
    }
    const validated = validateWithdrawalInput({ amountCents: params.amountCents });
    if (!validated.ok) {
        return { error: { kind: "invalid", details: validated.details } };
    }
    return { key, amountCents: validated.amountCents };
}

export async function createWithdrawal(
    deps: WithdrawalDeps,
    params: CreateWithdrawalParams
): Promise<CreateWithdrawalResult> {
    const request = validateRequest(params);
    if ("error" in request) {
        return request.error;
    }
    const { key, amountCents } = request;

    const producer = await deps.prisma.producer.findUnique({ where: { slug: params.producerSlug } });
    if (!producer) {
        return { kind: "unknown_producer" };
    }

    const requestHash = hashWithdrawalRequest({ amountCents });
    const idempotencyKey = effectiveIdempotencyKey(producer.id, key);

    const existing = await deps.prisma.idempotencyRecord.findUnique({ where: { key: idempotencyKey } });
    if (existing) {
        return resolveExistingWithdrawal(existing, requestHash, deps);
    }

    const balance = await computeBalance(deps.prisma, producer.id);
    if (balance.availableCents < amountCents) {
        return { kind: "insufficient_balance", availableCents: balance.availableCents };
    }

    const withdrawalId = newWithdrawalId();
    try {
        await deps.prisma.$transaction(async (tx) => {
            await tx.idempotencyRecord.create({
                data: {
                    key: idempotencyKey,
                    entityType: "withdrawal",
                    entityId: withdrawalId,
                    requestHash,
                    responseBody: "",
                    // 0 = resposta ainda não gravada (mesmo sinal do corpo vazio).
                    responseStatus: 0,
                },
            });
            await tx.withdrawal.create({
                data: {
                    id: withdrawalId,
                    producerId: producer.id,
                    amountCents: amountCents,
                    status: "PROCESSANDO",
                    idempotencyKey: key,
                    requestHash,
                },
            });
            // Reserva na MESMA transação: ou o pedido nasce com a reserva,
            // ou não nasce (sem saldo congelado fantasma).
            await reserveForWithdrawal(tx, {
                withdrawalId,
                producerId: producer.id,
                amountCents: amountCents,
                description: "reserva do pedido de saque",
            });
        });

        const register = await deps.provider.registerWithdrawal({ idempotencyKey: key, amount: amountCents });

        const row = await deps.prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
        if (!row) {
            return { kind: "stuck" };
        }

        const view = await applyRegisterOutcome(deps, row, register, key);

        await deps.prisma.idempotencyRecord.update({
            where: { key: idempotencyKey },
            data: { responseBody: JSON.stringify({ withdrawal: view }), responseStatus: 201 },
        });
        return { kind: "created", withdrawal: view };
    } catch (error) {
        if (isUniqueViolation(error)) {
            return { kind: "conflict" };
        }
        throw error;
    }
}

/** Consulta o provedor para um saque preso em AGUARDANDO_RESPOSTA (conferência manual). */
export async function checkWithdrawal(
    deps: WithdrawalDeps,
    id: string,
    producerId: string
): Promise<
    | { kind: "not_found" }
    | { kind: "already_settled"; withdrawal: WithdrawalView }
    | { kind: "settled"; withdrawal: WithdrawalView }
    | { kind: "still_pending"; withdrawal: WithdrawalView }
> {
    const row = await deps.prisma.withdrawal.findFirst({ where: { id, producerId } });
    if (!row) {
        return { kind: "not_found" };
    }
    if (row.status === "CONCLUÍDO" || row.status === "RECUSADO" || row.status === "FALHOU") {
        // Desfecho final: nada a conciliar.
        return { kind: "already_settled", withdrawal: toWithdrawalView(row) };
    }
    const lookup = await deps.provider.getWithdrawal(row.providerRef ?? row.idempotencyKey);
    const view = await reconcileWithdrawal(deps, row, lookup);
    if (view) {
        return { kind: "settled", withdrawal: view };
    }
    return { kind: "still_pending", withdrawal: toWithdrawalView(row) };
}

export async function listWithdrawals(deps: WithdrawalDeps, producerId: string): Promise<WithdrawalView[]> {
    const rows = await deps.prisma.withdrawal.findMany({
        where: { producerId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return rows.map(toWithdrawalView);
}

export async function getWithdrawal(
    deps: WithdrawalDeps,
    id: string,
    producerId: string
): Promise<WithdrawalView | null> {
    const row = await deps.prisma.withdrawal.findFirst({ where: { id, producerId } });
    return row ? toWithdrawalView(row) : null;
}
