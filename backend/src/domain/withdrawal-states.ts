// Estados do saque (ESPECIFICACAO.md, Etapa 5 Q1) — fonte da verdade das
// transições permitidas, no mesmo formato do grafo das cobranças.

export const WITHDRAWAL_STATUSES = ["PROCESSANDO", "AGUARDANDO_RESPOSTA", "CONCLUÍDO", "RECUSADO", "FALHOU"] as const;

export type WithdrawalStatus = (typeof WITHDRAWAL_STATUSES)[number];

const TRANSITIONS: Record<WithdrawalStatus, readonly WithdrawalStatus[]> = {
    PROCESSANDO: ["AGUARDANDO_RESPOSTA", "CONCLUÍDO", "RECUSADO", "FALHOU"],
    // "Não sei" (timeout/erro do provedor) só fecha via consulta — nunca
    // vira FALHOU sem evidência: o provedor pode já ter pago (Caso B).
    AGUARDANDO_RESPOSTA: ["CONCLUÍDO", "RECUSADO", "FALHOU"],
    // Desfechos finais: não voltam nem trocam entre si.
    CONCLUÍDO: [],
    RECUSADO: [],
    FALHOU: [],
};

export function isWithdrawalStatus(value: unknown): value is WithdrawalStatus {
    return typeof value === "string" && (WITHDRAWAL_STATUSES as readonly string[]).includes(value);
}

export function canWithdrawalTransition(from: WithdrawalStatus, to: WithdrawalStatus): boolean {
    return TRANSITIONS[from].includes(to);
}

/**
 * Origens de `to` — inverso do grafo, usado como guard de comparação-e-troca
 * (CAS) no UPDATE, igual ao das cobranças.
 */
export function withdrawalOriginsFor(to: WithdrawalStatus): readonly WithdrawalStatus[] {
    return (Object.keys(TRANSITIONS) as WithdrawalStatus[]).filter((from) => canWithdrawalTransition(from, to));
}
