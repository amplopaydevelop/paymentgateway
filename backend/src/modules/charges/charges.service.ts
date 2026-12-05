import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import type { ChargeStatus } from "../../domain/charge-states.js";
import { buildPixCode } from "../../domain/pix-code.js";
import { sha256Hex, stableStringify } from "../../lib/hash.js";
import { isUniqueViolation } from "../../lib/prisma-errors.js";
import type { PaymentLookup, ProviderClient, RegisterResult } from "../provider/provider-client.js";
import { buildWebhookDelivery } from "../webhooks/events.js";
import { creditSaleData } from "../withdrawals/ledger.js";
import { applyChargeTransition, expireChargeIfDue, recordTimelineEvent } from "./transitions.js";

const DEFAULT_PIX_EXPIRES_IN_MS = 30 * 60 * 1000;
const CHARGE_ID_PREFIX = "ch_";

/**
 * Janela de pagamento do Pix (DECISOES 34): `PIX_EXPIRES_MINUTES` em minutos,
 * default 30 — `0` faz a cobrança nascer vencida (útil para reproduzir o
 * Caso A sem esperar). Lido por chamada para permitir ajuste sem reiniciar.
 */
function pixExpiresInMs(): number {
    const raw = process.env.PIX_EXPIRES_MINUTES;
    // String vazia não pode virar 0 (Number("") === 0 = toda Pix nasce vencida).
    const minutes = raw === undefined || raw.trim() === "" ? 30 : Number(raw);
    return Number.isFinite(minutes) && minutes >= 0 ? minutes * 60_000 : DEFAULT_PIX_EXPIRES_IN_MS;
}

export interface CreateChargeInput {
    amount: number;
    method: string;
    buyerName: string;
    buyerEmail: string;
}

export interface ChargeView {
    id: string;
    status: string;
    amount: number;
    method: string;
    buyer: { name: string; email: string };
    pixCode: string | null;
    providerRef: string | null;
    createdAt: string;
    expiresAt: string | null;
}

export interface FieldError {
    field: string;
    message: string;
}

export type CreateChargeResult =
    | { kind: "created"; body: ChargeView }
    | { kind: "replayed"; body: ChargeView }
    | { kind: "invalid"; details: FieldError[] }
    | { kind: "missing_key" }
    | { kind: "invalid_key" }
    | { kind: "unknown_producer" }
    | { kind: "conflict" }
    | { kind: "in_progress" };

type ValidationResult = { ok: true; value: CreateChargeInput } | { ok: false; details: FieldError[] };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const METHODS = ["pix", "card"] as const;
/** Teto de negócio do simulador: R$ 1.000.000,00 em centavos. */
const MAX_AMOUNT_CENTS = 100_000_000;
const MAX_KEY_LENGTH = 255;

/**
 * Chave efetiva gravada no banco: escopada por produtor e endpoint — mesma
 * chave vinda de outro produtor (ou de POST /withdrawals) nunca faz replay
 * da cobrança alheia (regra 17: sem colisão entre tenants).
 */
export function effectiveIdempotencyKey(producerId: string, entityType: string, key: string): string {
    return `${producerId}:${entityType}:${key}`;
}

/** Hash do corpo bruto da requisição: qualquer diferença (inclusive campos extras) = conflito. */
export function hashChargeRequest(input: unknown): string {
    return sha256Hex(stableStringify(input));
}

function checkAmount(value: unknown): FieldError | null {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > MAX_AMOUNT_CENTS) {
        return { field: "amount", message: "inteiro de 1 a 100000000 centavos (ex.: 1970 = R$ 19,70)" };
    }
    return null;
}

function checkMethod(value: unknown): FieldError | null {
    if (typeof value !== "string" || !(METHODS as readonly string[]).includes(value)) {
        return { field: "method", message: '"pix" ou "card"' };
    }
    return null;
}

function checkBuyerName(value: unknown): FieldError | null {
    if (typeof value !== "string" || value.trim().length === 0 || value.length > 120) {
        return { field: "buyerName", message: "nome do comprador fictício, 1 a 120 caracteres" };
    }
    return null;
}

function checkBuyerEmail(value: unknown): FieldError | null {
    if (typeof value !== "string" || value.length > 200 || !EMAIL_PATTERN.test(value)) {
        return { field: "buyerEmail", message: "e-mail fictício válido (ex.: comprador@example.com)" };
    }
    return null;
}

export function validateChargeInput(input: unknown): ValidationResult {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
        return { ok: false, details: [{ field: "body", message: "esperado um objeto JSON" }] };
    }
    const raw = input as Record<string, unknown>;
    const errors = [
        checkAmount(raw.amount),
        checkMethod(raw.method),
        checkBuyerName(raw.buyerName),
        checkBuyerEmail(raw.buyerEmail),
    ];
    const details = errors.filter((error): error is FieldError => error !== null);
    if (details.length > 0) {
        return { ok: false, details };
    }
    return {
        ok: true,
        value: {
            amount: raw.amount as number,
            method: raw.method as string,
            buyerName: (raw.buyerName as string).trim(),
            buyerEmail: raw.buyerEmail as string,
        },
    };
}

function newChargeId(): string {
    return `${CHARGE_ID_PREFIX}${randomUUID().replaceAll("-", "")}`;
}

function toChargeView(charge: {
    id: string;
    status: string;
    amountCents: number;
    method: string;
    buyerName: string;
    buyerEmail: string;
    pixCode: string | null;
    providerRef: string | null;
    createdAt: Date;
    expiresAt: Date | null;
}): ChargeView {
    return {
        id: charge.id,
        status: charge.status,
        amount: charge.amountCents,
        method: charge.method,
        buyer: { name: charge.buyerName, email: charge.buyerEmail },
        pixCode: charge.pixCode,
        providerRef: charge.providerRef,
        createdAt: charge.createdAt.toISOString(),
        expiresAt: charge.expiresAt ? charge.expiresAt.toISOString() : null,
    };
}

/** Resolve uma Idempotency-Key já existente: replay, conflito ou presa em processamento. */
function resolveExistingRecord(
    record: { requestHash: string; responseBody: string },
    requestHash: string
): CreateChargeResult {
    if (record.requestHash !== requestHash) {
        return { kind: "conflict" };
    }
    if (record.responseBody === "") {
        // Registro sem resposta = primeiro pedido morreu no meio (nunca deveria
        // acontecer com a transação atômica) — pede retry em vez de duplicar.
        return { kind: "in_progress" };
    }
    return { kind: "replayed", body: JSON.parse(record.responseBody) as ChargeView };
}

interface ChargeDeps {
    prisma: PrismaClient;
    provider: ProviderClient;
}

interface CreateChargeParams {
    producerSlug: string;
    idempotencyKey: string | undefined;
    input: unknown;
}

interface NewChargeContext {
    key: string;
    producerId: string;
    requestHash: string;
    value: CreateChargeInput;
    chargeId: string;
    now: Date;
    expiresAt: Date | null;
    birth: BirthState;
}

/** Estado de nascimento da cobrança, decidido pela resposta do provedor (DECISOES 31). */
interface BirthState {
    status: string;
    providerRef: string | null;
    paidAt: Date | null;
    failureReason: string | null;
    event: { type: string; message: string; data: Record<string, unknown> } | null;
}

function birthStateFrom(registration: RegisterResult, chargeId: string, now: Date): BirthState {
    if (registration.kind === "unavailable") {
        // Timeout/5xx/erro de conexão = "não sei", não "deu errado" (E2Q2).
        return {
            status: "AGUARDANDO_RESPOSTA",
            providerRef: null,
            paidAt: null,
            failureReason: null,
            event: {
                type: "charge.provider_unavailable",
                message: `registro no provedor sem resposta: ${registration.reason}`,
                data: { reason: registration.reason },
            },
        };
    }
    if (registration.kind === "pending") {
        // Pix nasce pendente: o desfecho chega depois, via callback do provedor.
        return { status: "PENDENTE", providerRef: chargeId, paidAt: null, failureReason: null, event: null };
    }
    if (registration.status === "approved") {
        return {
            status: "PAGO",
            providerRef: chargeId,
            paidAt: now,
            failureReason: null,
            event: {
                type: "charge.status_changed",
                message: "PENDENTE → PAGO: aprovado pelo provedor no registro",
                data: { from: "PENDENTE", to: "PAGO", reason: "provider_approved" },
            },
        };
    }
    return {
        status: "RECUSADO",
        providerRef: chargeId,
        paidAt: null,
        failureReason: "recusado pelo provedor",
        event: {
            type: "charge.status_changed",
            message: "PENDENTE → RECUSADO: recusado pelo provedor no registro",
            data: { from: "PENDENTE", to: "RECUSADO", reason: "provider_rejected" },
        },
    };
}

async function persistNewCharge(deps: ChargeDeps, ctx: NewChargeContext): Promise<CreateChargeResult> {
    const { key, producerId, requestHash, value, chargeId, now, expiresAt, birth } = ctx;
    const view: ChargeView = {
        id: chargeId,
        status: birth.status,
        amount: value.amount,
        method: value.method,
        buyer: { name: value.buyerName, email: value.buyerEmail },
        pixCode: value.method === "pix" ? buildPixCode(chargeId, value.amount) : null,
        providerRef: birth.providerRef,
        createdAt: now.toISOString(),
        expiresAt: expiresAt ? expiresAt.toISOString() : null,
    };
    // Nasce PAGO/RECUSADO = o produtor já tem o que saber (Etapa 3).
    const webhook = buildWebhookDelivery(
        {
            id: chargeId,
            producerId,
            amountCents: value.amount,
            method: value.method,
            buyerName: value.buyerName,
            buyerEmail: value.buyerEmail,
        },
        birth.status,
        now
    );

    try {
        // Atômico: cobrança + resposta da idempotência + linha do tempo + o
        // aviso ao produtor nascem juntos — não existe janela em que outra
        // requisição veja metade. Quem perde a corrida da chave aborta aqui
        // (UNIQUE) e faz replay.
        await deps.prisma.$transaction([
            deps.prisma.charge.create({
                data: {
                    id: chargeId,
                    producerId,
                    amountCents: value.amount,
                    method: value.method,
                    status: birth.status,
                    buyerName: value.buyerName,
                    buyerEmail: value.buyerEmail,
                    pixCode: view.pixCode,
                    providerRef: birth.providerRef,
                    paidAt: birth.paidAt,
                    failureReason: birth.failureReason,
                    idempotencyKey: key,
                    requestHash,
                    expiresAt,
                },
            }),
            deps.prisma.idempotencyRecord.create({
                data: {
                    key,
                    requestHash,
                    entityType: "charge",
                    entityId: chargeId,
                    responseBody: JSON.stringify(view),
                    responseStatus: 201,
                },
            }),
            deps.prisma.timelineEvent.create({
                data: {
                    entityType: "charge",
                    entityId: chargeId,
                    type: "charge.created",
                    message: `Cobrança criada: ${value.method} de ${value.amount} centavos`,
                    data: JSON.stringify({ amount: value.amount, method: value.method, status: birth.status }),
                },
            }),
            ...(birth.event
                ? [
                      deps.prisma.timelineEvent.create({
                          data: {
                              entityType: "charge",
                              entityId: chargeId,
                              type: birth.event.type,
                              message: birth.event.message,
                              data: JSON.stringify(birth.event.data),
                          },
                      }),
                  ]
                : []),
            // Nasce PAGO = nasce com o crédito do líquido (Etapa 4), na mesma
            // transação do resto — caminho síncrono do registro no provedor.
            ...(birth.status === "PAGO"
                ? [
                      deps.prisma.ledgerEntry.create({
                          data: creditSaleData({ id: chargeId, producerId, amount: value.amount }, now),
                      }),
                  ]
                : []),
            ...(webhook ? [deps.prisma.webhookDelivery.create({ data: webhook })] : []),
        ]);
    } catch (error) {
        // Corrida: outra requisição com a mesma chave gravou primeiro — o
        // UNIQUE manda no conflito, a gente lê a resposta já gravada.
        if (isUniqueViolation(error)) {
            const winner = await deps.prisma.idempotencyRecord.findUnique({ where: { key } });
            if (winner) {
                return resolveExistingRecord(winner, requestHash);
            }
        }
        throw error;
    }

    return { kind: "created", body: view };
}

export async function createCharge(deps: ChargeDeps, params: CreateChargeParams): Promise<CreateChargeResult> {
    const key = params.idempotencyKey?.trim();
    if (!key) {
        return { kind: "missing_key" };
    }
    if (key.length > MAX_KEY_LENGTH) {
        return { kind: "invalid_key" };
    }

    const validated = validateChargeInput(params.input);
    if (!validated.ok) {
        return { kind: "invalid", details: validated.details };
    }

    const producer = await deps.prisma.producer.findUnique({ where: { slug: params.producerSlug } });
    if (!producer) {
        return { kind: "unknown_producer" };
    }

    const requestHash = hashChargeRequest(params.input);
    const effectiveKey = effectiveIdempotencyKey(producer.id, "charge", key);
    const existing = await deps.prisma.idempotencyRecord.findUnique({ where: { key: effectiveKey } });
    if (existing) {
        return resolveExistingRecord(existing, requestHash);
    }

    // Registra no provedor ANTES de persistir (DECISOES 31): a resposta decide
    // o estado de nascimento e cabe numa transação só. Idempotência já checada
    // acima — provedor não é chamado em replay/conflito.
    const chargeId = newChargeId();
    const now = new Date();
    const value = validated.value;
    const expiresAt = value.method === "pix" ? new Date(now.getTime() + pixExpiresInMs()) : null;
    const registration = await deps.provider.registerPayment({
        chargeId,
        amount: value.amount,
        method: value.method,
    });

    return persistNewCharge(deps, {
        key: effectiveKey,
        producerId: producer.id,
        requestHash,
        value,
        chargeId,
        now,
        expiresAt,
        birth: birthStateFrom(registration, chargeId, now),
    });
}

export async function getCharge(deps: ChargeDeps, id: string, producerId: string): Promise<ChargeView | null> {
    let charge = await deps.prisma.charge.findUnique({ where: { id } });
    // Ownership: devolver null para id de outro produtor não revela que existe.
    if (!charge || charge.producerId !== producerId) {
        return null;
    }
    const snapshot = charge;
    if (await deps.prisma.$transaction((tx) => expireChargeIfDue(tx, snapshot))) {
        charge = await deps.prisma.charge.findUnique({ where: { id } });
    }
    return charge ? toChargeView(charge) : null;
}

export interface CheckChargeResult {
    kind: "not_found" | "checked";
    view: ChargeView | null;
    providerStatus: PaymentLookup | null;
    changed: boolean;
}

/** Aplica o resultado da consulta ao provedor (guard: transição proibida = no-op). */
async function applyProviderLookup(
    prisma: PrismaClient,
    charge: { id: string; status: string },
    lookup: PaymentLookup
): Promise<boolean> {
    if (lookup === "unreachable") {
        // Transporte caiu no meio da consulta: segue "não sei" (E2Q2) — mantém
        // o status e registra a tentativa como prova para a tela de suporte.
        await recordTimelineEvent(prisma, {
            entityId: charge.id,
            type: "charge.provider_unreachable",
            message: "consulta ao provedor: sem resposta (timeout/erro de transporte)",
            data: { status: charge.status },
        });
        return false;
    }
    if (lookup === "approved" || lookup === "rejected") {
        const target: ChargeStatus = lookup === "approved" ? "PAGO" : "RECUSADO";
        const reason = lookup === "approved" ? "consulta ao provedor: aprovado" : "consulta ao provedor: recusado";
        // Transação interativa: status + evento na mesma atomicidade.
        return prisma.$transaction((tx) =>
            applyChargeTransition(tx, charge, target, { reason, data: { source: "provider_check" } })
        );
    }
    if (lookup === "unknown" && charge.status === "AGUARDANDO_RESPOSTA") {
        // O provedor não tem a transação — nem para confirmar nem para recusar.
        return prisma.$transaction((tx) =>
            applyChargeTransition(tx, charge, "FALHOU", {
                reason: "sem registro no provedor",
                data: { source: "provider_check" },
            })
        );
    }
    if (lookup === "unknown") {
        await recordTimelineEvent(prisma, {
            entityId: charge.id,
            type: "charge.provider_unknown",
            message: "consulta ao provedor: nenhuma transação encontrada",
            data: { status: charge.status },
        });
        return false;
    }
    // Pendente: a cobrança continua aberta, mas a consulta fica registrada
    // (sem isso a tela de suporte não enxerga o resultado enquanto pendurar).
    await recordTimelineEvent(prisma, {
        entityId: charge.id,
        type: "charge.provider_pending",
        message: "consulta ao provedor: pagamento segue pendente",
        data: { status: charge.status },
    });
    return false;
}

/**
 * Consulta o provedor sob demanda (tela de suporte / recuperação de timeout)
 * e fecha a cobrança com o desfecho encontrado (E2Q2).
 */
export async function checkCharge(deps: ChargeDeps, id: string, producerId: string): Promise<CheckChargeResult> {
    let charge = await deps.prisma.charge.findUnique({ where: { id } });
    if (!charge || charge.producerId !== producerId) {
        return { kind: "not_found", view: null, providerStatus: null, changed: false };
    }
    const snapshot = charge;
    if (await deps.prisma.$transaction((tx) => expireChargeIfDue(tx, snapshot))) {
        charge = await deps.prisma.charge.findUnique({ where: { id } });
        if (!charge) {
            return { kind: "not_found", view: null, providerStatus: null, changed: false };
        }
    }

    const lookup = await deps.provider.getPayment(id);
    const changed = await applyProviderLookup(deps.prisma, charge, lookup);

    const fresh = await deps.prisma.charge.findUnique({ where: { id } });
    if (!fresh) {
        return { kind: "not_found", view: null, providerStatus: lookup, changed };
    }
    return { kind: "checked", view: toChargeView(fresh), providerStatus: lookup, changed };
}
