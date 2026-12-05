import type {
    PaymentLookup,
    ProviderClient,
    RegisterResult,
    WithdrawalLookup,
    WithdrawalRegisterResult,
} from "../../src/modules/provider/provider-client.js";

export interface FakeProvider extends ProviderClient {
    /** Registros feitos pelo gateway, na ordem. */
    readonly registerCalls: { chargeId: string; amount: number; method: string }[];
    /** Consultas feitas pelo gateway, na ordem. */
    readonly getCalls: string[];
    /** Saques registrados pelo gateway, na ordem. */
    readonly withdrawalCalls: { idempotencyKey: string; amount: number }[];
    /** Consultas de saque feitas pelo gateway, na ordem. */
    readonly withdrawalLookups: string[];
    setRegisterResult(
        result: RegisterResult | ((input: { chargeId: string; amount: number; method: string }) => RegisterResult)
    ): void;
    setLookup(lookup: PaymentLookup | ((chargeId: string) => PaymentLookup)): void;
    setWithdrawalRegisterResult(
        result:
            WithdrawalRegisterResult | ((input: { idempotencyKey: string; amount: number }) => WithdrawalRegisterResult)
    ): void;
    setWithdrawalLookup(lookup: WithdrawalLookup | ((key: string) => WithdrawalLookup)): void;
    /** Zera os arrays de chamadas (entre testes). */
    resetCalls(): void;
}

interface FakeProviderOptions {
    register?: RegisterResult | ((input: { chargeId: string; amount: number; method: string }) => RegisterResult);
    lookup?: PaymentLookup | ((chargeId: string) => PaymentLookup);
    withdrawalRegister?:
        WithdrawalRegisterResult | ((input: { idempotencyKey: string; amount: number }) => WithdrawalRegisterResult);
    withdrawalLookup?: WithdrawalLookup | ((key: string) => WithdrawalLookup);
}

function resolve<T>(value: T | ((arg: never) => T), arg: unknown): T {
    return typeof value === "function" ? (value as (arg: unknown) => T)(arg) : value;
}

/**
 * Fake instantâneo do provedor para os testes do gateway: registra as
 * chamadas e devolve o resultado programado (default: pendente).
 */
export function fakeProvider(options: FakeProviderOptions = {}): FakeProvider {
    const registerCalls: FakeProvider["registerCalls"] = [];
    const getCalls: FakeProvider["getCalls"] = [];
    const withdrawalCalls: FakeProvider["withdrawalCalls"] = [];
    const withdrawalLookups: FakeProvider["withdrawalLookups"] = [];
    let registerResult = options.register ?? ({ kind: "pending" } as RegisterResult);
    let lookup = options.lookup ?? ("pending" as PaymentLookup);
    let withdrawalRegisterResult = options.withdrawalRegister ?? ({ kind: "pending" } as WithdrawalRegisterResult);
    let withdrawalLookup = options.withdrawalLookup ?? ("pending" as WithdrawalLookup);

    return {
        registerCalls,
        getCalls,
        withdrawalCalls,
        withdrawalLookups,
        setRegisterResult(result) {
            registerResult = result;
        },
        setLookup(next) {
            lookup = next;
        },
        setWithdrawalRegisterResult(result) {
            withdrawalRegisterResult = result;
        },
        setWithdrawalLookup(next) {
            withdrawalLookup = next;
        },
        async registerPayment(input) {
            registerCalls.push(input);
            return resolve(registerResult, input);
        },
        async getPayment(chargeId) {
            getCalls.push(chargeId);
            return resolve(lookup, chargeId);
        },
        async registerWithdrawal(input) {
            withdrawalCalls.push(input);
            return resolve(withdrawalRegisterResult, input);
        },
        async getWithdrawal(key) {
            withdrawalLookups.push(key);
            return resolve(withdrawalLookup, key);
        },
        resetCalls() {
            registerCalls.length = 0;
            getCalls.length = 0;
            withdrawalCalls.length = 0;
            withdrawalLookups.length = 0;
        },
    };
}
