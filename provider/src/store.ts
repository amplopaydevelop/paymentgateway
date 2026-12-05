// Estado em memória do provedor falso — nada persiste entre restarts
// (decisão no DECISOES.md: simulador, não precisa de banco).

export type PaymentStatus = "pending" | "approved" | "rejected";
export type BehaviorMode = "approve" | "reject" | "delay" | "timeout" | "error500";

export interface PaymentRecord {
    chargeId: string;
    amount: number;
    method: string;
    status: PaymentStatus;
    createdAt: Date;
}

/** Saque no provedor: deduplicado pela chave de idempotência do gateway. */
export type WithdrawalStatus = "processing" | "concluded" | "rejected";

export interface WithdrawalRecord {
    idempotencyKey: string;
    amount: number;
    status: WithdrawalStatus;
    createdAt: Date;
}

export interface Behavior {
    mode: BehaviorMode;
    delayMs: number;
}

export const BEHAVIOR_MODES: readonly BehaviorMode[] = ["approve", "reject", "delay", "timeout", "error500"];

const payments = new Map<string, PaymentRecord>();
const withdrawals = new Map<string, WithdrawalRecord>();
let behavior: Behavior = { mode: "approve", delayMs: 0 };

export function resetStore(): void {
    payments.clear();
    withdrawals.clear();
    behavior = { mode: "approve", delayMs: 0 };
}

export function getBehavior(): Behavior {
    return { ...behavior };
}

export function setBehavior(next: Partial<Behavior>): Behavior {
    behavior = { ...behavior, ...next };
    return getBehavior();
}

export function registerPayment(input: { chargeId: string; amount: number; method: string }): PaymentRecord {
    const existing = payments.get(input.chargeId);
    // Re-registro (corrida do gateway) não reseta um desfecho já dado.
    if (existing) {
        return existing;
    }
    const record: PaymentRecord = { ...input, status: "pending", createdAt: new Date() };
    payments.set(input.chargeId, record);
    return record;
}

export function getPayment(chargeId: string): PaymentRecord | undefined {
    return payments.get(chargeId);
}

export function decidePayment(chargeId: string, status: PaymentStatus): PaymentRecord | undefined {
    const record = payments.get(chargeId);
    if (record) {
        record.status = status;
    }
    return record;
}

export function listPayments(): PaymentRecord[] {
    return [...payments.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * Registra um saque deduplicando por chave de idempotência — a mesma chave
 * (reenvio do gateway) devolve o mesmo registro sem reexecutar.
 */
export function registerWithdrawal(input: { idempotencyKey: string; amount: number }): WithdrawalRecord {
    const existing = withdrawals.get(input.idempotencyKey);
    if (existing) {
        return existing;
    }
    const record: WithdrawalRecord = { ...input, status: "processing", createdAt: new Date() };
    withdrawals.set(input.idempotencyKey, record);
    return record;
}

export function getWithdrawal(idempotencyKey: string): WithdrawalRecord | undefined {
    return withdrawals.get(idempotencyKey);
}

export function decideWithdrawal(idempotencyKey: string, status: WithdrawalStatus): WithdrawalRecord | undefined {
    const record = withdrawals.get(idempotencyKey);
    if (record) {
        record.status = status;
    }
    return record;
}

export function listWithdrawals(): WithdrawalRecord[] {
    return [...withdrawals.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}
