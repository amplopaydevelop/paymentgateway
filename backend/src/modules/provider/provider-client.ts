// Fronteira gateway → provedor falso. Interface injetável: os testes do
// gateway usam um fake instantâneo; a aplicação usa HTTP de verdade.

export type RegisterResult =
    | { kind: "decided"; status: "approved" | "rejected" }
    | { kind: "pending" }
    | { kind: "unavailable"; reason: string };

/**
 * Resultado de uma consulta ao provedor:
 * - `unknown`: o provedor respondeu 404 — não tem a transação;
 * - `unreachable`: o transporte falhou (timeout, 5xx, conexão) — não se sabe
 *   nada (E2Q2: "não sei" ≠ "não existe", DECISOES 36).
 */
export type PaymentLookup = "approved" | "rejected" | "pending" | "unknown" | "unreachable";

/** Desfecho de um saque no provedor — mesmos significados do `PaymentLookup`. */
export type WithdrawalLookup = "concluded" | "rejected" | "pending" | "unknown" | "unreachable";

export type WithdrawalRegisterResult =
    | { kind: "decided"; status: "concluded" | "rejected" }
    | { kind: "pending" }
    | { kind: "unavailable"; reason: string };

export interface ProviderClient {
    registerPayment(input: { chargeId: string; amount: number; method: string }): Promise<RegisterResult>;
    getPayment(chargeId: string): Promise<PaymentLookup>;
    registerWithdrawal(input: { idempotencyKey: string; amount: number }): Promise<WithdrawalRegisterResult>;
    getWithdrawal(idempotencyKey: string): Promise<WithdrawalLookup>;
}

export interface HttpProviderOptions {
    baseUrl?: string;
    timeoutMs?: number;
}

const DEFAULT_BASE_URL = "http://localhost:4001";
/** Timeout do gateway ao provedor (simulador: 2 s — ver DECISOES.md). */
const DEFAULT_TIMEOUT_MS = 2000;

function resolveBaseUrl(option?: string): string {
    return option ?? process.env.PROVIDER_URL ?? DEFAULT_BASE_URL;
}

function resolveTimeoutMs(option?: number): number {
    const raw = option ?? Number(process.env.PROVIDER_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

function unavailable(reason: string): RegisterResult {
    return { kind: "unavailable", reason };
}

export function httpProviderClient(options: HttpProviderOptions = {}): ProviderClient {
    const baseUrl = resolveBaseUrl(options.baseUrl);
    const timeoutMs = resolveTimeoutMs(options.timeoutMs);

    return {
        async registerPayment(input) {
            try {
                const res = await fetch(`${baseUrl}/payments`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (!res.ok) {
                    return unavailable(`provedor respondeu ${res.status}`);
                }
                const data = (await res.json()) as { status?: string };
                if (data.status === "approved" || data.status === "rejected") {
                    return { kind: "decided", status: data.status };
                }
                return { kind: "pending" };
            } catch (error) {
                const message = error instanceof Error ? error.message : "erro desconhecido";
                return unavailable(message);
            }
        },

        async getPayment(chargeId) {
            try {
                const res = await fetch(`${baseUrl}/payments/${encodeURIComponent(chargeId)}`, {
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (res.status === 404) {
                    return "unknown";
                }
                if (!res.ok) {
                    // 5xx/4xx ≠ "não existe": o transporte respondeu, mas sem
                    // desfecho confiável — tratado como indisponível.
                    return "unreachable";
                }
                const data = (await res.json()) as { status?: string };
                if (data.status === "approved" || data.status === "rejected" || data.status === "pending") {
                    return data.status;
                }
                return "unreachable";
            } catch {
                // Timeout, conexão recusada ou corpo ilegível: não se sabe.
                return "unreachable";
            }
        },

        async registerWithdrawal(input) {
            try {
                const res = await fetch(`${baseUrl}/withdrawals`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (!res.ok) {
                    return { kind: "unavailable", reason: `provedor respondeu ${res.status}` };
                }
                const data = (await res.json()) as { status?: string };
                if (data.status === "concluded" || data.status === "rejected") {
                    return { kind: "decided", status: data.status };
                }
                return { kind: "pending" };
            } catch (error) {
                const message = error instanceof Error ? error.message : "erro desconhecido";
                return { kind: "unavailable", reason: message };
            }
        },

        async getWithdrawal(idempotencyKey) {
            try {
                const res = await fetch(`${baseUrl}/withdrawals/${encodeURIComponent(idempotencyKey)}`, {
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (res.status === 404) {
                    return "unknown";
                }
                if (!res.ok) {
                    return "unreachable";
                }
                const data = (await res.json()) as { status?: string };
                if (data.status === "concluded" || data.status === "rejected" || data.status === "pending") {
                    return data.status;
                }
                return "unreachable";
            } catch {
                return "unreachable";
            }
        },
    };
}
