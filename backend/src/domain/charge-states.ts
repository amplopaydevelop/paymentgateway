// Estados da cobrança (ESPECIFICACAO.md, Etapa 1 Q2) — fonte da verdade
// das transições permitidas. Exercitada pelos testes de contrato e chamada
// pelas transições de status (`transitions.ts`, `callbacks.service.ts`).

export const CHARGE_STATUSES = ["PENDENTE", "AGUARDANDO_RESPOSTA", "PAGO", "RECUSADO", "FALHOU", "EXPIRADO"] as const;

export type ChargeStatus = (typeof CHARGE_STATUSES)[number];

const TRANSITIONS: Record<ChargeStatus, readonly ChargeStatus[]> = {
    // PENDENTE → todos os demais: inclusive PAGO é o caminho do Caso A
    // (confirmação do Pix que chega tarde, depois do pedido expirar).
    PENDENTE: ["AGUARDANDO_RESPOSTA", "PAGO", "RECUSADO", "FALHOU", "EXPIRADO"],
    // "Não sei" (timeout do provedor) só fecha via consulta ao provedor —
    // a spec lista PAGO/RECUSADO/FALHOU; EXPIRADO não é desfecho daqui.
    AGUARDANDO_RESPOSTA: ["PAGO", "RECUSADO", "FALHOU"],
    // Desfechos finais: nunca voltam para PENDENTE nem trocam entre si —
    // RECUSADO → PAGO exigiria um novo pagamento (outra cobrança).
    PAGO: [],
    RECUSADO: [],
    FALHOU: [],
    // Pix pode cair depois do prazo: EXPIRADO → PAGO com confirmação tardia.
    EXPIRADO: ["PAGO"],
};

export function isChargeStatus(value: unknown): value is ChargeStatus {
    return typeof value === "string" && (CHARGE_STATUSES as readonly string[]).includes(value);
}

export function canTransition(from: ChargeStatus, to: ChargeStatus): boolean {
    return TRANSITIONS[from].includes(to);
}

/**
 * Status a partir dos quais `to` é alcançável — inverso do grafo, usado como
 * guard de comparação-e-troca (CAS) no UPDATE: fecha a corrida entre ler o
 * status e escrever o novo (dois avisos simultâneos não aplicam duas vezes).
 */
export function originsFor(to: ChargeStatus): readonly ChargeStatus[] {
    return (Object.keys(TRANSITIONS) as ChargeStatus[]).filter((from) => canTransition(from, to));
}
